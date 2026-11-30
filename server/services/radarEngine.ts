import { getServiceSupabase } from '../db.ts';
import { getServerEnv } from '../env.ts';
import { fetchViaResidentialProxy, CHROME_UA } from './residentialProxy.ts';
import { parseBatchJobsHtml, type ParsedSearchJob } from '../../shared/jobHtmlParser.ts';
import { calculateAccuratePostedDate } from '../../shared/dateUtils.ts';
import { hydrateAndClassifyJobOnServer } from './enrichmentEngine.ts';
import { scanCompanyRosterServer } from './leadOcean.ts';

export interface DailyRadarSchedule {
  enabled: boolean;
  intervalHours: number;
  status: 'idle' | 'running';
  lastRunAt: string | null;
  nextRunAt: string | null;
  lastResult?: {
    totalCompanies: number;
    newJobsFound: number;
    errorsCount: number;
    durationSec: number;
    finishedAt: string;
  };
}

const DEFAULT_SCHEDULE: DailyRadarSchedule = {
  enabled: false,
  intervalHours: 24,
  status: 'idle',
  lastRunAt: null,
  nextRunAt: null
};

export async function getScheduleConfig(): Promise<DailyRadarSchedule> {
  const supabase = getServiceSupabase();
  const { data } = await supabase
    .from('system_settings')
    .select('value')
    .eq('key', 'daily_radar_schedule')
    .maybeSingle();

  return { ...DEFAULT_SCHEDULE, ...(data?.value || {}) };
}

export async function saveScheduleConfig(patch: Partial<DailyRadarSchedule>): Promise<DailyRadarSchedule> {
  const supabase = getServiceSupabase();
  const current = await getScheduleConfig();
  const next: DailyRadarSchedule = { ...current, ...patch };
  if (patch.enabled === true && !next.nextRunAt) {
    next.nextRunAt = new Date(Date.now() + next.intervalHours * 3600_000).toISOString();
  }
  await supabase
    .from('system_settings')
    .upsert({ key: 'daily_radar_schedule', value: next, updated_at: new Date().toISOString() }, { onConflict: 'key' });
  return next;
}

async function scanBatchIds(numericIds: string[], maxPages = 5): Promise<{ jobs: ParsedSearchJob[]; hitCap: boolean }> {
  const pageSize = 10;
  const jobs: ParsedSearchJob[] = [];
  const seen = new Set<string>();
  let hitCap = false;

  for (let p = 0; p < maxPages; p++) {
    const url = `https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search?f_C=${numericIds.join(',')}&geoId=92000000&f_TPR=r86400&sortBy=DD&start=${p * pageSize}`;
    let res = { status: 0, body: '' };
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const fetched = await fetchViaResidentialProxy(url, { 'User-Agent': CHROME_UA }, undefined, 5, attempt > 1);
        res = fetched;
        if (fetched.status === 200 && (fetched.body.includes('base-search-card') || fetched.body.trim().length > 400)) {
          break;
        }
      } catch {
        // retry on fresh IP
      }
      if (attempt < 3) await new Promise((r) => setTimeout(r, 700 * attempt));
    }
    if (res.status !== 200 || !res.body) break;
    const pageJobs = parseBatchJobsHtml(res.body);
    if (pageJobs.length === 0) break;
    for (const j of pageJobs) {
      if (!seen.has(j.jobId)) {
        seen.add(j.jobId);
        jobs.push(j);
      }
    }
    if (pageJobs.length < pageSize) break;
    if (p === maxPages - 1) hitCap = true;
  }

  return { jobs, hitCap };
}

/**
 * 1M-Company Ready Daily Radar Engine:
 * - Cursor-based keyset pagination (never loads 1M rows into RAM)
 * - Concurrent worker pool (default 15 parallel 50-ID batches via DataImpulse)
 * - Adaptive batch splitting if a 50-ID batch hits LinkedIn's 50-result cap
 * - Stage 2 targeted hydration, gpt-6-luna classification, and LeadOcean roster (respecting cooldown locks)
 * - Checkpoints progress in radar_sweep_runs
 */
export async function executeDailyRadarScan(
  triggerSource = 'scheduled',
  options: { concurrency?: number; maxCompaniesPerRun?: number } = {}
): Promise<{ success: boolean; reason?: string; runId?: string; totalCompanies?: number; newJobsFound?: number }> {
  const supabase = getServiceSupabase();
  const workerId = `radar_${process.pid}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

  const { data: lockOk } = await supabase.rpc('acquire_radar_scan_lock', {
    p_worker_id: workerId,
    p_timeout_seconds: 14400
  });
  if (lockOk === false) {
    return { success: false, reason: 'ALREADY_RUNNING_ON_WORKER' };
  }

  const startTime = Date.now();
  await saveScheduleConfig({ status: 'running' });

  const { data: runRow } = await supabase
    .from('radar_sweep_runs')
    .insert({ trigger_source: triggerSource, status: 'running' })
    .select('id')
    .single();
  const runId = runRow?.id as string | undefined;

  let totalCompanies = 0;
  let batchesDone = 0;
  let newJobsFound = 0;
  let errorsCount = 0;
  let cursorId: string | null = null;

  const CONCURRENCY = Math.min(Math.max(options.concurrency ?? 15, 1), 40);
  const DB_PAGE_SIZE = 2500;
  const BATCH_SIZE = 50;

  try {
    while (true) {
      let query = supabase
        .from('master_companies')
        .select('id, name, domain, linkedin_company_id')
        .eq('status', 'active_pool')
        .not('linkedin_company_id', 'is', null)
        .order('id', { ascending: true })
        .limit(DB_PAGE_SIZE);

      if (cursorId) query = query.gt('id', cursorId);

      const { data: chunkCompanies, error } = await query;
      if (error) throw error;
      if (!chunkCompanies || chunkCompanies.length === 0) break;

      cursorId = chunkCompanies[chunkCompanies.length - 1].id;
      totalCompanies += chunkCompanies.length;

      // Split into 50-company batches
      const batches: typeof chunkCompanies[] = [];
      for (let i = 0; i < chunkCompanies.length; i += BATCH_SIZE) {
        batches.push(chunkCompanies.slice(i, i + BATCH_SIZE));
      }

      let batchIdx = 0;
      const runWorker = async () => {
        while (batchIdx < batches.length) {
          const batch = batches[batchIdx++];
          if (!batch) break;

          const idToCompany = new Map<string, (typeof batch)[number]>();
          const nameToCompany = new Map<string, (typeof batch)[number]>();
          for (const c of batch) {
            if (c.linkedin_company_id) idToCompany.set(c.linkedin_company_id, c);
            if (c.name) nameToCompany.set(c.name.toLowerCase().trim(), c);
          }

          try {
            const numericIds = batch.map((c) => c.linkedin_company_id as string);
            let collected: ParsedSearchJob[] = [];

            const firstPass = await scanBatchIds(numericIds, 5);
            collected = firstPass.jobs;

            // Adaptive splitting: if 50 companies hit the 50-job ceiling, split into 10-ID sub-batches
            if (firstPass.hitCap && numericIds.length > 10) {
              const splitJobs: ParsedSearchJob[] = [];
              const seenSplit = new Set<string>();
              for (let s = 0; s < numericIds.length; s += 10) {
                const subIds = numericIds.slice(s, s + 10);
                const subRes = await scanBatchIds(subIds, 5);
                for (const sj of subRes.jobs) {
                  if (!seenSplit.has(sj.jobId)) {
                    seenSplit.add(sj.jobId);
                    splitJobs.push(sj);
                  }
                }
              }
              if (splitJobs.length > collected.length) collected = splitJobs;
            }

            if (collected.length > 0) {
              const insertRows: any[] = [];
              for (const job of collected) {
                let matched: (typeof batch)[number] | undefined;
                if (job.companyUrl) {
                  const m = job.companyUrl.match(/\/company\/(\d+)/i);
                  if (m && idToCompany.has(m[1])) matched = idToCompany.get(m[1]);
                }
                if (!matched && job.companyName) {
                  matched = nameToCompany.get(job.companyName.toLowerCase().trim());
                }
                if (!matched && batch.length === 1) matched = batch[0];
                if (!matched) continue;

                insertRows.push({
                  company_id: matched.id,
                  linkedin_job_id: job.jobId,
                  title: job.title,
                  company_name: matched.name,
                  location: job.location || 'Remote / Global',
                  posted_date: calculateAccuratePostedDate(job.postedDate, job.postedDateRelative, true),
                  posted_date_relative: job.postedDateRelative || 'today',
                  job_url: job.jobUrl,
                  status: 'ACTIVE'
                });
              }

              if (insertRows.length > 0) {
                const existingIds = new Set<string>();
                const { data: existingJobs } = await supabase
                  .from('master_jobs')
                  .select('linkedin_job_id')
                  .in(
                    'linkedin_job_id',
                    insertRows.map((r) => r.linkedin_job_id)
                  );
                for (const ej of existingJobs || []) existingIds.add(ej.linkedin_job_id);

                const trulyNew = insertRows.filter((r) => !existingIds.has(r.linkedin_job_id));
                if (trulyNew.length > 0) {
                  const { data: inserted } = await supabase
                    .from('master_jobs')
                    .upsert(trulyNew, { onConflict: 'linkedin_job_id' })
                    .select('id, company_id, linkedin_job_id, title, company_name, location');

                  if (inserted && inserted.length > 0) {
                    newJobsFound += inserted.length;
                    // Stage 2: hydrate + classify new jobs & enqueue LeadOcean roster checks (deduped by company)
                    const newCompanyIds = new Set<string>();
                    for (const j of inserted) {
                      await hydrateAndClassifyJobOnServer(j);
                      newCompanyIds.add(j.company_id);
                    }
                    for (const cid of newCompanyIds) {
                      await scanCompanyRosterServer(cid, { clientId: null });
                    }
                  }
                }
              }
            }

            await supabase
              .from('master_companies')
              .update({ last_scanned_at: new Date().toISOString() })
              .in(
                'id',
                batch.map((c) => c.id)
              );
          } catch (batchErr: any) {
            errorsCount++;
            console.warn('[RadarEngine] Batch error:', batchErr?.message);
          } finally {
            batchesDone++;
          }
        }
      };

      await Promise.all(Array.from({ length: CONCURRENCY }, () => runWorker()));

      if (runId) {
        await supabase
          .from('radar_sweep_runs')
          .update({
            total_companies: totalCompanies,
            batches_done: batchesDone,
            new_jobs_found: newJobsFound,
            errors_count: errorsCount,
            cursor_last_id: cursorId
          })
          .eq('id', runId);
      }

      if (options.maxCompaniesPerRun && totalCompanies >= options.maxCompaniesPerRun) {
        break;
      }
      if (chunkCompanies.length < DB_PAGE_SIZE) break;
    }

    const durationSec = Math.round((Date.now() - startTime) / 1000);
    const finishedAt = new Date().toISOString();
    const current = await getScheduleConfig();
    await saveScheduleConfig({
      status: 'idle',
      lastRunAt: finishedAt,
      nextRunAt: current.enabled
        ? new Date(Date.now() + current.intervalHours * 3600_000).toISOString()
        : null,
      lastResult: { totalCompanies, newJobsFound, errorsCount, durationSec, finishedAt }
    });

    if (runId) {
      await supabase
        .from('radar_sweep_runs')
        .update({ status: 'completed', finished_at: finishedAt })
        .eq('id', runId);
    }

    return { success: true, runId, totalCompanies, newJobsFound };
  } catch (err: any) {
    await saveScheduleConfig({ status: 'idle' });
    if (runId) {
      await supabase
        .from('radar_sweep_runs')
        .update({ status: 'failed', finished_at: new Date().toISOString(), summary: { error: err?.message } })
        .eq('id', runId);
    }
    return { success: false, reason: err?.message || 'Radar sweep failed', runId };
  } finally {
    await supabase.rpc('release_radar_scan_lock', { p_worker_id: workerId });
  }
}

let schedulerInterval: ReturnType<typeof setInterval> | null = null;

export function startBackgroundScheduler(): void {
  if (schedulerInterval) return;
  const env = getServerEnv();
  const workerEnabled = env.AUTO_RADAR_WORKER_ENABLED === 'true';

  schedulerInterval = setInterval(async () => {
    if (!workerEnabled) return;
    try {
      const cfg = await getScheduleConfig();
      if (!cfg.enabled || cfg.status === 'running') return;
      const due = !cfg.nextRunAt || Date.parse(cfg.nextRunAt) <= Date.now();
      if (due) {
        await executeDailyRadarScan('scheduled');
      }
    } catch (e: any) {
      console.warn('[RadarScheduler] Tick error:', e?.message);
    }
  }, 60_000);
}
