import { getServiceSupabase } from '../db.ts';
import { createPgClient } from '../pgClient.ts';
import { getServerEnv } from '../env.ts';
import { fetchViaResidentialProxy, CHROME_UA } from './residentialProxy.ts';
import { parseBatchJobsHtml, type ParsedSearchJob } from '../../shared/jobHtmlParser.ts';
import { calculateAccuratePostedDate } from '../../shared/dateUtils.ts';
import { hydrateAndClassifyJobOnServer } from './enrichmentEngine.ts';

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
  enabled: true,
  intervalHours: 24,
  status: 'idle',
  lastRunAt: null,
  nextRunAt: null
};

const STALE_SWEEP_MS = 15 * 60_000;
let _isSweepRunning = false;

async function mapWithConcurrency<T>(
  items: T[],
  concurrency: number,
  fn: (item: T) => Promise<void>
): Promise<void> {
  if (items.length === 0) return;
  let idx = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (idx < items.length) {
      const current = items[idx++];
      if (current !== undefined) await fn(current);
    }
  });
  await Promise.all(workers);
}

export async function recoverStuckRadarSweep(force = false): Promise<{ recovered: boolean; reason?: string }> {
  if (_isSweepRunning) {
    return { recovered: false, reason: 'Sweep is actively running in this process' };
  }

  const supabase = getServiceSupabase();
  const [{ data: schedRow }, { data: lockRow }, { data: runningRuns }] = await Promise.all([
    supabase.from('system_settings').select('value, updated_at').eq('key', 'daily_radar_schedule').maybeSingle(),
    supabase.from('system_settings').select('value, updated_at').eq('key', 'radar_scan_lock').maybeSingle(),
    supabase
      .from('radar_sweep_runs')
      .select('id, started_at')
      .eq('status', 'running')
      .order('started_at', { ascending: false })
      .limit(10)
  ]);

  const schedVal = (schedRow?.value || {}) as Partial<DailyRadarSchedule>;
  const lockVal = (lockRow?.value || {}) as { locked_by?: string | null; locked_at?: string | null };
  const hasRunningStatus = schedVal.status === 'running';
  const hasHeldLock = Boolean(lockVal.locked_by);
  const hasRunningRows = Boolean(runningRuns && runningRuns.length > 0);

  if (!hasRunningStatus && !hasHeldLock && !hasRunningRows) {
    return { recovered: false, reason: 'No stuck sweep detected' };
  }

  const timestamps = [
    schedRow?.updated_at ? Date.parse(schedRow.updated_at) : NaN,
    lockRow?.updated_at ? Date.parse(lockRow.updated_at) : NaN,
    lockVal.locked_at ? Date.parse(lockVal.locked_at) : NaN,
    runningRuns?.[0]?.started_at ? Date.parse(runningRuns[0].started_at) : NaN
  ].filter((t) => Number.isFinite(t));

  const latestUpdateMs = timestamps.length > 0 ? Math.max(...timestamps) : 0;
  const isStale = force || !latestUpdateMs || Date.now() - latestUpdateMs > STALE_SWEEP_MS;

  if (!isStale) {
    return { recovered: false, reason: 'Active sweep updated within the last 15 minutes' };
  }

  const nowIso = new Date().toISOString();
  if (hasRunningStatus) {
    const recoveredSchedule: DailyRadarSchedule = {
      ...DEFAULT_SCHEDULE,
      ...schedVal,
      status: 'idle'
    };
    await supabase
      .from('system_settings')
      .upsert({ key: 'daily_radar_schedule', value: recoveredSchedule, updated_at: nowIso }, { onConflict: 'key' });
  }

  if (hasHeldLock) {
    await supabase
      .from('system_settings')
      .upsert(
        { key: 'radar_scan_lock', value: { locked_by: null, locked_at: null, expires_at: null }, updated_at: nowIso },
        { onConflict: 'key' }
      );
  }

  if (hasRunningRows && runningRuns) {
    await supabase
      .from('radar_sweep_runs')
      .update({
        status: 'failed',
        finished_at: nowIso,
        summary: { error: force ? 'Manually recovered stuck sweep' : 'Recovered stale sweep lock (>15m without update)' }
      })
      .in(
        'id',
        runningRuns.map((r) => r.id)
      );
  }

  return { recovered: true };
}

export async function getScheduleConfig(): Promise<DailyRadarSchedule> {
  const supabase = getServiceSupabase();
  const { data } = await supabase
    .from('system_settings')
    .select('value')
    .eq('key', 'daily_radar_schedule')
    .maybeSingle();

  const cfg: DailyRadarSchedule = { ...DEFAULT_SCHEDULE, ...(data?.value || {}) };
  if (_isSweepRunning) {
    return { ...cfg, status: 'running' };
  }
  if (cfg.status === 'running') {
    const rec = await recoverStuckRadarSweep(false);
    if (rec.recovered) {
      return { ...cfg, status: 'idle' };
    }
  }
  return cfg;
}

export async function saveScheduleConfig(patch: Partial<DailyRadarSchedule>): Promise<DailyRadarSchedule> {
  const supabase = getServiceSupabase();
  const current = await getScheduleConfig();
  const next: DailyRadarSchedule = { ...current, ...patch };
  if (next.enabled === true && (!next.nextRunAt || patch.intervalHours !== undefined)) {
    next.nextRunAt = new Date(Date.now() + next.intervalHours * 3600_000).toISOString();
  }
  await supabase
    .from('system_settings')
    .upsert({ key: 'daily_radar_schedule', value: next, updated_at: new Date().toISOString() }, { onConflict: 'key' });
  return next;
}

export function computeLookbackWindowSec(lastRunAt?: string | null, intervalHours = 24): number {
  const intervalSec = Math.max(1, intervalHours) * 3600;
  let elapsedSec = intervalSec;
  if (lastRunAt) {
    const parsed = Date.parse(lastRunAt);
    if (!Number.isNaN(parsed)) {
      elapsedSec = Math.max(elapsedSec, Math.floor((Date.now() - parsed) / 1000) + 3600);
    }
  }
  if (elapsedSec <= 24 * 3600) return 86400;
  if (elapsedSec <= 48 * 3600) return 172800;
  if (elapsedSec <= 7 * 24 * 3600) return 604800;
  return 2592000;
}

function isAuthwallOrChallengeHtml(html: string): boolean {
  if (!html) return false;
  if (html.includes('base-search-card')) return false;
  return (
    /authwall|uas\/login|checkpoint\/challenge|captcha-internal|verify you are a human|session_redirect/i.test(html)
  );
}

function normalizeCompanyNameForMatch(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/\b(incorporated|inc|llc|ltd|limited|corp|corporation|co|company|plc|gmbh|ag|sa|bv|pty)\b\.?/gi, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function extractLinkedInVanitySlug(url?: string | null): string | null {
  if (!url) return null;
  const m = url.match(/\/company\/([^/?#]+)/i);
  if (!m) return null;
  const slug = decodeURIComponent(m[1]).toLowerCase().trim();
  if (!slug || /^\d+$/.test(slug) || slug.startsWith('pending-') || slug.startsWith('unknown-')) return null;
  return slug;
}

async function scanBatchIds(
  numericIds: string[],
  maxPages = 100,
  lookbackSec = 86400
): Promise<{ jobs: ParsedSearchJob[]; hitCap: boolean; hadError: boolean }> {
  const pageSize = 10;
  const jobs: ParsedSearchJob[] = [];
  const seen = new Set<string>();
  let hitCap = false;
  let hadError = false;

  for (let p = 0; p < maxPages; p++) {
    const tprParam = lookbackSec > 0 ? `&f_TPR=r${lookbackSec}` : '';
    const url = `https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search?f_C=${numericIds.join(',')}&geoId=92000000${tprParam}&sortBy=DD&start=${p * pageSize}`;
    let res = { status: 0, body: '' };
    let lastErr = '';
    const MAX_ATTEMPTS = 5;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        const fetched = await fetchViaResidentialProxy(url, { 'User-Agent': CHROME_UA }, undefined, 5, attempt > 1, {
          retries: 1
        });
        res = fetched;
        const isChallenge = isAuthwallOrChallengeHtml(fetched.body);
        if (fetched.status === 200 && !isChallenge) {
          break;
        }
        lastErr = isChallenge ? `authwall/challenge (HTTP ${fetched.status})` : `HTTP ${fetched.status}`;
      } catch (err: any) {
        lastErr = err?.message || 'proxy fetch error';
      }
      if (attempt < MAX_ATTEMPTS) {
        const backoffMs = 700 * attempt + Math.floor(Math.random() * 800);
        await new Promise((r) => setTimeout(r, backoffMs));
      }
    }
    if (res.status !== 200 || isAuthwallOrChallengeHtml(res.body)) {
      console.warn(
        `[RadarEngine] Batch page failed after ${MAX_ATTEMPTS} attempts (${numericIds.length} IDs, start=${p * pageSize}): ${lastErr}`
      );
      hadError = true;
      break;
    }
    if (!res.body) break;
    const pageJobs = parseBatchJobsHtml(res.body);
    if (pageJobs.length === 0) break;
    let newOnPage = 0;
    for (const j of pageJobs) {
      if (!seen.has(j.jobId)) {
        seen.add(j.jobId);
        jobs.push(j);
        newOnPage++;
      }
    }
    // Guard against LinkedIn repeating already-seen pages near pagination limits
    if (newOnPage === 0) break;
    if (pageJobs.length < pageSize) break;
    if (p === maxPages - 1) hitCap = true;
  }

  return { jobs, hitCap, hadError };
}

async function scanBatchAdaptive(
  numericIds: string[],
  lookbackSec: number,
  depth = 0
): Promise<{ jobs: ParsedSearchJob[]; hadError: boolean }> {
  const res = await scanBatchIds(numericIds, 100, lookbackSec);
  const merged = new Map<string, ParsedSearchJob>();
  for (const j of res.jobs) merged.set(j.jobId, j);
  let hadError = res.hadError;

  if (res.hitCap && numericIds.length > 1 && depth < 3) {
    const chunkSize = depth === 0 ? 30 : depth === 1 ? 6 : 1;
    for (let s = 0; s < numericIds.length; s += chunkSize) {
      const subIds = numericIds.slice(s, s + chunkSize);
      const subRes = await scanBatchAdaptive(subIds, lookbackSec, depth + 1);
      if (subRes.hadError) hadError = true;
      for (const sj of subRes.jobs) {
        if (!merged.has(sj.jobId)) merged.set(sj.jobId, sj);
      }
    }
  }

  return { jobs: Array.from(merged.values()), hadError };
}

/**
 * Backfill pass: classify (and hydrate when needed) up to `max` recent ACTIVE jobs
 * that are missing JEV classification or missing description within the last 14 days.
 */
export async function backfillUnclassifiedJobsServer(max = 20): Promise<number> {
  const supabase = getServiceSupabase();
  const fourteenDaysAgo = new Date(Date.now() - 14 * 24 * 3600_000).toISOString();
  const { data: jobs, error } = await supabase
    .from('master_jobs')
    .select('id, linkedin_job_id, title, company_name, location, description')
    .eq('status', 'ACTIVE')
    .or(`jev_classified_at.is.null,and(description.is.null,created_at.gt.${fourteenDaysAgo})`)
    .order('created_at', { ascending: false })
    .limit(max);

  if (error || !jobs || jobs.length === 0) {
    if (error) console.warn('[RadarEngine] Backfill query failed:', error.message);
    return 0;
  }

  let classified = 0;
  await mapWithConcurrency(jobs, 5, async (job) => {
    const ok = await hydrateAndClassifyJobOnServer(job);
    if (ok) classified++;
  });
  return classified;
}

export interface RadarCompanyInput {
  id: string;
  name: string;
  linkedin_url?: string | null;
  linkedin_company_id: string;
}

export async function runRadarBatchForCompanies(
  batch: RadarCompanyInput[],
  lookbackSec: number,
  options: { clearBaselineError?: boolean } = {}
): Promise<{ newJobsFound: number; hadError: boolean }> {
  const supabase = getServiceSupabase();
  const idToCompany = new Map<string, RadarCompanyInput>();
  const slugToCompany = new Map<string, RadarCompanyInput>();
  const nameToCompany = new Map<string, RadarCompanyInput>();
  const normNameToCompany = new Map<string, RadarCompanyInput>();
  for (const c of batch) {
    if (c.linkedin_company_id) idToCompany.set(c.linkedin_company_id, c);
    const slug = extractLinkedInVanitySlug(c.linkedin_url);
    if (slug) slugToCompany.set(slug, c);
    if (c.name) {
      nameToCompany.set(c.name.toLowerCase().trim(), c);
      const norm = normalizeCompanyNameForMatch(c.name);
      if (norm) normNameToCompany.set(norm, c);
    }
  }

  const numericIds = batch.map((c) => c.linkedin_company_id).filter(Boolean);
  if (numericIds.length === 0) return { newJobsFound: 0, hadError: false };

  let { jobs: collected, hadError } = await scanBatchAdaptive(numericIds, lookbackSec, 0);
  if (hadError) {
    await new Promise((r) => setTimeout(r, 2500 + Math.floor(Math.random() * 1500)));
    const retryRes = await scanBatchAdaptive(numericIds, lookbackSec, 0);
    const merged = new Map<string, ParsedSearchJob>();
    for (const j of collected) merged.set(j.jobId, j);
    for (const j of retryRes.jobs) merged.set(j.jobId, j);
    collected = Array.from(merged.values());
    hadError = retryRes.hadError;
  }

  let newJobsFound = 0;
  if (collected.length > 0) {
    const insertRows: any[] = [];
    for (const job of collected) {
      let matched: RadarCompanyInput | undefined;
      if (job.companyUrl) {
        const m = job.companyUrl.match(/\/company\/(\d+)/i);
        if (m && idToCompany.has(m[1])) matched = idToCompany.get(m[1]);
        if (!matched) {
          const slug = extractLinkedInVanitySlug(job.companyUrl);
          if (slug && slugToCompany.has(slug)) matched = slugToCompany.get(slug);
        }
      }
      if (!matched && job.companyName) {
        matched = nameToCompany.get(job.companyName.toLowerCase().trim());
        if (!matched) {
          const norm = normalizeCompanyNameForMatch(job.companyName);
          if (norm && normNameToCompany.has(norm)) matched = normNameToCompany.get(norm);
        }
      }
      if (!matched && batch.length === 1) matched = batch[0];
      if (!matched) continue;

      insertRows.push({
        company_id: matched.id,
        linkedin_job_id: job.jobId,
        title: job.title,
        company_name: matched.name,
        location: job.location || 'Remote / Global',
        posted_date: calculateAccuratePostedDate(
          job.postedDate,
          job.postedDateRelative,
          lookbackSec > 0 && lookbackSec <= 86400
        ),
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
          .upsert(trulyNew, { onConflict: 'linkedin_job_id', ignoreDuplicates: true })
          .select('id');
        if (inserted && inserted.length > 0) {
          newJobsFound = inserted.length;
        }
      }
    }
  }

  if (!hadError && options.clearBaselineError !== undefined) {
    const scanStamp = new Date().toISOString();
    const ids = batch.map((c) => c.id);
    const patch = options.clearBaselineError
      ? { last_scanned_at: scanStamp, error_message: null }
      : { last_scanned_at: scanStamp };
    await supabase.from('master_companies').update(patch).in('id', ids);
  }

  return { newJobsFound, hadError };
}

/**
 * Atomically decrements errors_count (and adds any newly discovered jobs) on the parent
 * radar_sweep_runs row once a queued radar_sweep_batch retry succeeds.
 */
export async function recordRadarRetryRecovered(runId: string, newJobsFound: number): Promise<void> {
  if (!runId) return;
  const addJobs = Math.max(0, Math.floor(newJobsFound || 0));
  const supabase = getServiceSupabase();

  let updatedRow: { errors_count: number; new_jobs_found: number; finished_at: string | null } | null = null;
  if (getServerEnv().DATABASE_URL) {
    const pgClient = createPgClient();
    try {
      await pgClient.connect();
      const res = await pgClient.query(
        `UPDATE public.radar_sweep_runs
         SET errors_count = GREATEST(0, COALESCE(errors_count, 0) - 1),
             new_jobs_found = COALESCE(new_jobs_found, 0) + $2
         WHERE id = $1
         RETURNING errors_count, new_jobs_found, finished_at`,
        [runId, addJobs]
      );
      if (res.rows[0]) {
        updatedRow = {
          errors_count: Number(res.rows[0].errors_count) || 0,
          new_jobs_found: Number(res.rows[0].new_jobs_found) || 0,
          finished_at: res.rows[0].finished_at ? new Date(res.rows[0].finished_at).toISOString() : null
        };
      }
    } catch (err: any) {
      console.warn('[RadarEngine] recordRadarRetryRecovered PG error:', err?.message);
    } finally {
      await pgClient.end().catch(() => {});
    }
  } else {
    const { data: runRow } = await supabase
      .from('radar_sweep_runs')
      .select('errors_count, new_jobs_found, finished_at')
      .eq('id', runId)
      .maybeSingle();
    if (runRow) {
      const nextErr = Math.max(0, Number(runRow.errors_count || 0) - 1);
      const nextJobs = Number(runRow.new_jobs_found || 0) + addJobs;
      await supabase
        .from('radar_sweep_runs')
        .update({ errors_count: nextErr, new_jobs_found: nextJobs })
        .eq('id', runId);
      updatedRow = {
        errors_count: nextErr,
        new_jobs_found: nextJobs,
        finished_at: runRow.finished_at || null
      };
    }
  }

  // Keep the "Last Run Result" summary card in sync if this retry belonged to the latest sweep
  if (updatedRow && updatedRow.finished_at) {
    try {
      const cfg = await getScheduleConfig();
      if (cfg.lastResult?.finishedAt && Date.parse(cfg.lastResult.finishedAt) === Date.parse(updatedRow.finished_at)) {
        await saveScheduleConfig({
          lastResult: {
            ...cfg.lastResult,
            errorsCount: updatedRow.errors_count,
            newJobsFound: updatedRow.new_jobs_found
          }
        });
      }
    } catch {
      // Non-blocking UI summary sync
    }
  }
}

/**
 * 1M-Company Ready Daily Radar Engine:
 * - Cursor-based keyset pagination (never loads 1M rows into RAM)
 * - Concurrent worker pool (default 10 parallel 150-ID batches via DataImpulse)
 * - Adaptive batch splitting (150 -> 30 -> 6 -> 1) only if a batch hits LinkedIn's 1,000-result ceiling
 * - Durable retry queue via background_jobs (radar_sweep_batch) for any batch still failing after Pass 2
 * - Stage 1 discovers & inserts new jobs only; Stage 2 workers hydrate, classify, and fetch LeadOcean asynchronously
 * - Batches last_scanned_at writes per DB page (instead of per batch)
 * - Checkpoints progress in radar_sweep_runs
 */
export async function executeDailyRadarScan(
  triggerSource = 'scheduled',
  options: { concurrency?: number; maxCompaniesPerRun?: number } = {}
): Promise<{ success: boolean; reason?: string; runId?: string; totalCompanies?: number; newJobsFound?: number }> {
  if (_isSweepRunning) {
    return { success: false, reason: 'ALREADY_RUNNING' };
  }

  const supabase = getServiceSupabase();
  const workerId = `radar_${process.pid}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

  const { data: lockOk } = await supabase.rpc('acquire_radar_scan_lock', {
    p_worker_id: workerId,
    p_timeout_seconds: 14400
  });
  if (lockOk === false) {
    return { success: false, reason: 'ALREADY_RUNNING_ON_WORKER' };
  }

  _isSweepRunning = true;
  const startTime = Date.now();
  const prevSchedule = await getScheduleConfig();
  const lookbackSec = computeLookbackWindowSec(prevSchedule.lastRunAt, prevSchedule.intervalHours);
  await saveScheduleConfig({ status: 'running' });

  // Keep page size <= Supabase PostgREST's 1,000-row ceiling so sweeps never stop early.
  const DB_PAGE_SIZE = 1000;
  // Verified empirically: LinkedIn honors company IDs at position #100, #150, and #250.
  // 150 keeps URL length ~1,400 chars while cutting total requests & 429 exposure by 3x vs 50.
  const BATCH_SIZE = 150;
  const CONCURRENCY = Math.min(Math.max(options.concurrency ?? 10, 1), 40);

  let eligibleCount = 0;
  const { data: summaryRow, error: summaryErr } = await supabase
    .from('metrics_summary')
    .select('active_pool_companies')
    .eq('scope_key', 'global')
    .maybeSingle();

  if (!summaryErr && summaryRow) {
    eligibleCount = Number(summaryRow.active_pool_companies) || 0;
  } else {
    const { count } = await supabase
      .from('master_companies')
      .select('id', { count: 'exact', head: true })
      .eq('status', 'active_pool')
      .not('linkedin_company_id', 'is', null);
    eligibleCount = count ?? 0;
  }

  const cappedTotal = options.maxCompaniesPerRun
    ? Math.min(eligibleCount, options.maxCompaniesPerRun)
    : eligibleCount;
  const expectedBatchesTotal = Math.ceil(cappedTotal / BATCH_SIZE);

  const { data: runRow } = await supabase
    .from('radar_sweep_runs')
    .insert({ trigger_source: triggerSource, status: 'running', batches_total: expectedBatchesTotal })
    .select('id')
    .single();
  const runId = runRow?.id as string | undefined;

  let totalCompanies = 0;
  let batchesDone = 0;
  let newJobsFound = 0;
  let errorsCount = 0;
  let cursorId: string | null = null;

  try {
    while (true) {
      const remainingBudget = options.maxCompaniesPerRun
        ? options.maxCompaniesPerRun - totalCompanies
        : DB_PAGE_SIZE;
      if (options.maxCompaniesPerRun && remainingBudget <= 0) break;

      const pageLimit = options.maxCompaniesPerRun ? Math.min(DB_PAGE_SIZE, remainingBudget) : DB_PAGE_SIZE;

      let query = supabase
        .from('master_companies')
        .select('id, name, domain, linkedin_url, linkedin_company_id')
        .eq('status', 'active_pool')
        .not('linkedin_company_id', 'is', null)
        .order('id', { ascending: true })
        .limit(pageLimit);

      if (cursorId) query = query.gt('id', cursorId);

      const { data: chunkCompanies, error } = await query;
      if (error) throw error;
      if (!chunkCompanies || chunkCompanies.length === 0) break;

      cursorId = chunkCompanies[chunkCompanies.length - 1].id;
      totalCompanies += chunkCompanies.length;

      // Split into BATCH_SIZE-company batches
      const batches: typeof chunkCompanies[] = [];
      for (let i = 0; i < chunkCompanies.length; i += BATCH_SIZE) {
        batches.push(chunkCompanies.slice(i, i + BATCH_SIZE));
      }
      const scannedIdsInPage: string[] = [];

      let batchIdx = 0;
      const runWorker = async () => {
        while (batchIdx < batches.length) {
          const batch = batches[batchIdx++];
          if (!batch) break;
          // Small random stagger spreads burst pressure across concurrent workers
          await new Promise((r) => setTimeout(r, 100 + Math.floor(Math.random() * 150)));

          try {
            const batchInput: RadarCompanyInput[] = batch.map((c) => ({
              id: c.id,
              name: c.name,
              linkedin_url: (c as any).linkedin_url,
              linkedin_company_id: c.linkedin_company_id as string
            }));
            const batchRes = await runRadarBatchForCompanies(batchInput, lookbackSec);
            newJobsFound += batchRes.newJobsFound;
            if (batchRes.hadError) {
              errorsCount++;
              // Enqueue durable retry (~20m later) so failed batches don't wait 4 hours
              await supabase.from('background_jobs').insert({
                job_type: 'radar_sweep_batch',
                status: 'queued',
                priority: 5,
                max_attempts: 3,
                run_after: new Date(Date.now() + 20 * 60_000).toISOString(),
                payload: {
                  companies: batchInput,
                  lookbackSec,
                  source: 'radar_retry',
                  runId: runId || null
                }
              });
            } else {
              for (const c of batch) scannedIdsInPage.push(c.id);
            }
          } catch (batchErr: any) {
            errorsCount++;
            console.warn('[RadarEngine] Batch error:', batchErr?.message);
          } finally {
            batchesDone++;
          }
        }
      };

      await Promise.all(Array.from({ length: CONCURRENCY }, () => runWorker()));

      // Batch last_scanned_at updates across the entire DB page (cuts DB writes dramatically)
      if (scannedIdsInPage.length > 0) {
        const scanStamp = new Date().toISOString();
        for (let s = 0; s < scannedIdsInPage.length; s += 1000) {
          await supabase
            .from('master_companies')
            .update({ last_scanned_at: scanStamp })
            .in('id', scannedIdsInPage.slice(s, s + 1000));
        }
      }

      if (runId) {
        await supabase
          .from('radar_sweep_runs')
          .update({
            total_companies: totalCompanies,
            batches_total: Math.max(expectedBatchesTotal, batchesDone),
            batches_done: batchesDone,
            new_jobs_found: newJobsFound,
            errors_count: errorsCount,
            cursor_last_id: cursorId
          })
          .eq('id', runId);
      }

      // Refresh schedule heartbeat timestamp so long sweeps aren't mistaken for stale locks
      await supabase
        .from('system_settings')
        .update({ updated_at: new Date().toISOString() })
        .eq('key', 'daily_radar_schedule');

      if (options.maxCompaniesPerRun && totalCompanies >= options.maxCompaniesPerRun) {
        break;
      }
      // Do NOT break on chunkCompanies.length < pageLimit: PostgREST max-rows may return fewer rows
      // than requested. The loop stops safely on chunkCompanies.length === 0 at the top.
    }

    // Catch up older unclassified or missing-description ACTIVE jobs
    await backfillUnclassifiedJobsServer(20);

    // Automatically refresh summary totals right after each completed radar sweep
    try {
      if (getServerEnv().DATABASE_URL) {
        const pgClient = createPgClient();
        try {
          await pgClient.connect();
          await pgClient.query('SELECT public.refresh_metrics_summary(NULL)');
        } finally {
          await pgClient.end().catch(() => {});
        }
      } else {
        await supabase.rpc('refresh_metrics_summary', { p_client_id: null });
      }
    } catch {
      // Non-blocking if metrics_summary isn't available yet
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
        .update({
          status: 'completed',
          total_companies: totalCompanies,
          batches_total: Math.max(expectedBatchesTotal, batchesDone),
          batches_done: batchesDone,
          new_jobs_found: newJobsFound,
          errors_count: errorsCount,
          finished_at: finishedAt
        })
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
    _isSweepRunning = false;
    await supabase.rpc('release_radar_scan_lock', { p_worker_id: workerId });
  }
}

export const runDailyRadarSweep = executeDailyRadarScan;

let schedulerInterval: ReturnType<typeof setInterval> | null = null;

export function startBackgroundScheduler(): void {
  if (schedulerInterval) return;
  const env = getServerEnv();
  const workerEnabled = env.AUTO_RADAR_WORKER_ENABLED === 'true';

  if (workerEnabled) {
    recoverStuckRadarSweep(false).catch(() => {});
  }

  schedulerInterval = setInterval(async () => {
    if (!workerEnabled || _isSweepRunning) return;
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
