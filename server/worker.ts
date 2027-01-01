import { getServerEnv } from './env.ts';
import { getServiceSupabase } from './db.ts';
import { enrichCompanyServer, hydrateAndClassifyJobOnServer } from './services/enrichmentEngine.ts';
import { scanCompanyRosterServer } from './services/leadOcean.ts';
import { recordRadarRetryRecovered, runRadarBatchForCompanies, startBackgroundScheduler, type RadarCompanyInput } from './services/radarEngine.ts';
import { generateJobsExportCsv } from './services/exportService.ts';
import { processTamImportFile, type TamImportRow } from './services/tamStreamIngest.ts';
import type { BackgroundJobRecord } from '../shared/types.ts';

const env = getServerEnv();
const workerId = `worker_${process.pid}_${Math.random().toString(36).slice(2, 7)}`;
const WORKER_CONCURRENCY = Math.min(Math.max(Number(env.WORKER_CONCURRENCY || 50) || 50, 1), 200);
const STAGE2_JOB_CONCURRENCY = Math.min(Math.max(Number(env.STAGE2_JOB_CONCURRENCY || 8) || 8, 1), 50);
const STAGE2_ROSTER_CONCURRENCY = Math.min(Math.max(Number(env.STAGE2_ROSTER_CONCURRENCY || 3) || 3, 1), 20);
const BG_JOB_CONCURRENCY = 10;

const IDLE_POLL_MS = 10_000;
const IMPORT_IDLE_POLL_MS = 2_000;
const ACTIVE_REFILL_MS = 300;
const STAGE2_POLL_MS = 2_000;
const MAINTENANCE_INTERVAL_MS = 60 * 60_000; // check hourly; refresh summary once every 24h
const HEARTBEAT_INTERVAL_MS = 60_000;

let isShuttingDown = false;
let activeBgJobs = 0;
let activeImports = 0;
let activeDirect = 0;
let activeStage2Jobs = 0;
let activeStage2Rosters = 0;

let _directQueueAvailable: boolean | null = null;
let _directQueueDidWork = false;
let _stage2JobsAvailable: boolean | null = null;
let _stage2RostersAvailable: boolean | null = null;
let _importsAvailable: boolean | null = null;
let directClaimInFlight = false;

const activeTimers = new Set<NodeJS.Timeout>();

function totalInFlight(): number {
  return activeBgJobs + activeImports + activeDirect + activeStage2Jobs + activeStage2Rosters;
}

function schedule(fn: () => void, ms: number): void {
  if (isShuttingDown) return;
  const t = setTimeout(() => {
    activeTimers.delete(t);
    fn();
  }, ms);
  activeTimers.add(t);
}

function isPermanentFailureMessage(msg?: string | null): boolean {
  if (!msg) return false;
  return /404|not found|blacklisted|deleted profile|missing valid linkedin|unsupported job type|missing payload/i.test(msg);
}

// ── Lane 1: Background Jobs (CSV exports, manual hydration/roster, legacy) ──
async function processSingleBackgroundJob(job: BackgroundJobRecord): Promise<void> {
  const supabase = getServiceSupabase();
  try {
    if (job.job_type === 'company_enrich') {
      const companyId = String(job.payload?.companyId || '');
      await supabase
        .from('background_jobs')
        .update({ progress: { stage: 'enriching', companyId }, updated_at: new Date().toISOString() })
        .eq('id', job.id);
      const res = await enrichCompanyServer(companyId, { skipInlineStage2: true });
      if (!res.success && !res.blacklisted && !isPermanentFailureMessage(res.error) && job.attempts < job.max_attempts) {
        throw new Error(res.error || 'Transient company enrichment failure');
      }
      await supabase
        .from('background_jobs')
        .update({
          status: res.success ? 'completed' : 'failed',
          progress: { stage: res.success ? 'completed' : 'failed', companyId, jobsFound: res.jobsFound },
          result: res,
          error_message: res.error || null,
          updated_at: new Date().toISOString()
        })
        .eq('id', job.id);
      return;
    }

    if (job.job_type === 'job_hydrate_classify') {
      const jobId = String(job.payload?.jobId || '');
      const { data: jobRow } = await supabase
        .from('master_jobs')
        .select('id, linkedin_job_id, title, company_name, location, description, status')
        .eq('id', jobId)
        .maybeSingle();
      if (!jobRow || jobRow.status === 'CLOSED') {
        await supabase
          .from('background_jobs')
          .update({
            status: 'completed',
            progress: { stage: 'skipped', jobId },
            result: { skipped: true },
            updated_at: new Date().toISOString()
          })
          .eq('id', job.id);
        return;
      }
      await supabase
        .from('background_jobs')
        .update({ progress: { stage: 'hydrating', jobId }, updated_at: new Date().toISOString() })
        .eq('id', job.id);
      const ok = await hydrateAndClassifyJobOnServer(jobRow);
      if (!ok) {
        const { data: after } = await supabase.from('master_jobs').select('status').eq('id', jobId).maybeSingle();
        if (after?.status !== 'CLOSED' && job.attempts < job.max_attempts) {
          throw new Error('Job hydration/classification returned incomplete');
        }
      }
      await supabase
        .from('background_jobs')
        .update({
          status: ok ? 'completed' : 'failed',
          progress: { stage: ok ? 'completed' : 'failed', jobId },
          result: { ok },
          updated_at: new Date().toISOString()
        })
        .eq('id', job.id);
      return;
    }

    if (job.job_type === 'roster_enrich') {
      const companyId = String(job.payload?.companyId || '');
      await supabase
        .from('background_jobs')
        .update({ progress: { stage: 'scanning_roster', companyId }, updated_at: new Date().toISOString() })
        .eq('id', job.id);
      const res = await scanCompanyRosterServer(companyId, { clientId: job.client_id });
      if (!res.success && !isPermanentFailureMessage(res.reason) && job.attempts < job.max_attempts) {
        throw new Error(res.reason || 'Transient roster scan failure');
      }
      await supabase
        .from('background_jobs')
        .update({
          status: res.success ? 'completed' : 'failed',
          progress: { stage: res.success ? 'completed' : 'failed', companyId },
          result: res,
          error_message: res.reason || null,
          updated_at: new Date().toISOString()
        })
        .eq('id', job.id);
      return;
    }

    if (job.job_type === 'radar_sweep_batch') {
      const companies = (Array.isArray(job.payload?.companies) ? job.payload.companies : []) as RadarCompanyInput[];
      const lookbackSec = Number(job.payload?.lookbackSec ?? 86400);
      const isBaselineRetry = job.payload?.source === 'baseline_retry';
      if (companies.length === 0) {
        await supabase
          .from('background_jobs')
          .update({
            status: 'completed',
            progress: { stage: 'skipped', reason: 'empty_batch' },
            result: { skipped: true },
            updated_at: new Date().toISOString()
          })
          .eq('id', job.id);
        return;
      }

      await supabase
        .from('background_jobs')
        .update({ progress: { stage: 'scanning_batch', count: companies.length }, updated_at: new Date().toISOString() })
        .eq('id', job.id);

      const res = await runRadarBatchForCompanies(companies, Number.isFinite(lookbackSec) ? lookbackSec : 86400, {
        clearBaselineError: isBaselineRetry
      });
      if (res.hadError && job.attempts < job.max_attempts) {
        throw new Error(`Radar retry batch hit rate limit (${companies.length} companies)`);
      }

      if (!res.hadError && !isBaselineRetry && job.payload?.runId) {
        await recordRadarRetryRecovered(String(job.payload.runId), res.newJobsFound);
      }

      await supabase
        .from('background_jobs')
        .update({
          status: res.hadError ? 'failed' : 'completed',
          progress: { stage: res.hadError ? 'failed' : 'completed', count: companies.length, newJobsFound: res.newJobsFound },
          result: res,
          error_message: res.hadError ? 'Exhausted retry attempts on HTTP 429/challenge' : null,
          updated_at: new Date().toISOString()
        })
        .eq('id', job.id);
      return;
    }

    if (job.job_type === 'export_csv') {
      const exportId = String(job.payload?.exportId || '');
      if (!exportId) {
        await supabase
          .from('background_jobs')
          .update({
            status: 'failed',
            progress: { stage: 'failed' },
            error_message: 'Missing payload.exportId',
            updated_at: new Date().toISOString()
          })
          .eq('id', job.id);
        return;
      }

      await supabase
        .from('background_jobs')
        .update({ progress: { stage: 'generating_csv', exportId }, updated_at: new Date().toISOString() })
        .eq('id', job.id);

      await generateJobsExportCsv(exportId);

      const { data: expRow } = await supabase
        .from('client_exports')
        .select('status, row_count, error_message')
        .eq('id', exportId)
        .maybeSingle();

      const ok = expRow?.status === 'completed';
      await supabase
        .from('background_jobs')
        .update({
          status: ok ? 'completed' : 'failed',
          progress: { stage: ok ? 'completed' : 'failed', exportId, rowCount: expRow?.row_count || 0 },
          result: { exportId, status: expRow?.status || null, rowCount: expRow?.row_count || 0 },
          error_message: expRow?.error_message || (ok ? null : 'CSV export did not complete'),
          updated_at: new Date().toISOString()
        })
        .eq('id', job.id);
      return;
    }

    await supabase
      .from('background_jobs')
      .update({ status: 'failed', error_message: `Unsupported job type: ${job.job_type}` })
      .eq('id', job.id);
  } catch (err: any) {
    const canRetry = job.attempts < job.max_attempts;
    const retryDelayMs =
      job.job_type === 'radar_sweep_batch' ? job.attempts * 15 * 60_000 : job.attempts * 30_000;
    await supabase
      .from('background_jobs')
      .update({
        status: canRetry ? 'queued' : 'failed',
        run_after: canRetry ? new Date(Date.now() + retryDelayMs).toISOString() : undefined,
        locked_by: null,
        locked_at: null,
        error_message: err?.message || 'Worker exception',
        updated_at: new Date().toISOString()
      })
      .eq('id', job.id);
  }
}

async function runBgJobsLoop(): Promise<void> {
  if (isShuttingDown) return;
  let delay = IDLE_POLL_MS;
  try {
    const freeSlots = BG_JOB_CONCURRENCY - activeBgJobs;
    if (freeSlots > 0) {
      const supabase = getServiceSupabase();
      const { data: claimed, error } = await supabase.rpc('claim_background_jobs', {
        p_worker_id: workerId,
        p_job_types: ['company_enrich', 'job_hydrate_classify', 'roster_enrich', 'radar_sweep_batch', 'export_csv'],
        p_limit: freeSlots
      });
      if (!error && claimed && claimed.length > 0) {
        const jobs = claimed as BackgroundJobRecord[];
        delay = jobs.length >= freeSlots ? ACTIVE_REFILL_MS : STAGE2_POLL_MS;
        for (const j of jobs) {
          activeBgJobs++;
          void processSingleBackgroundJob(j).finally(() => {
            activeBgJobs--;
            if (activeBgJobs === 0 && !isShuttingDown) schedule(runBgJobsLoop, ACTIVE_REFILL_MS);
          });
        }
      }
    } else {
      delay = ACTIVE_REFILL_MS;
    }
  } catch (err: any) {
    console.warn('[Worker] bgJobs loop error:', err?.message);
  }
  schedule(runBgJobsLoop, delay);
}

// ── Lane 2: Streaming CSV Imports (runs independently; never waits behind enrichment) ──
async function runTamImportsLoop(): Promise<void> {
  if (isShuttingDown) return;
  if (_importsAvailable === false || activeImports >= 1) {
    schedule(runTamImportsLoop, IMPORT_IDLE_POLL_MS);
    return;
  }
  let delay = IMPORT_IDLE_POLL_MS;
  try {
    const supabase = getServiceSupabase();
    const { data, error } = await supabase.rpc('claim_pending_tam_imports', {
      p_worker_id: workerId,
      p_limit: 1
    });
    if (error) {
      if (/could not find the function|does not exist/i.test(error.message)) {
        _importsAvailable = false;
      } else {
        console.warn('[Worker] claim_pending_tam_imports error:', error.message);
      }
    } else {
      _importsAvailable = true;
      const rows = (data || []) as TamImportRow[];
      if (rows.length > 0) {
        delay = ACTIVE_REFILL_MS;
        activeImports++;
        // Wake direct queue right after an import completes
        void processTamImportFile(rows[0]).finally(() => {
          activeImports--;
          schedule(runDirectEnrichLoop, ACTIVE_REFILL_MS);
        });
      }
    }
  } catch (err: any) {
    console.warn('[Worker] tamImports loop error:', err?.message);
  }
  schedule(runTamImportsLoop, delay);
}

// ── Lane 3: True Sliding-Pool Direct Company Enrichment (never waits for 1 slow company!) ──
async function processDirectCompany(row: { id: string; attempts: number; name: string }): Promise<void> {
  const supabase = getServiceSupabase();
  try {
    const res = await enrichCompanyServer(row.id, { skipInlineStage2: true });
    if (res.success || res.blacklisted) {
      await supabase
        .from('master_companies')
        .update({ locked_by: null, locked_at: null, next_retry_at: null })
        .eq('id', row.id);
    } else if (!isPermanentFailureMessage(res.error) && row.attempts < 3) {
      await supabase
        .from('master_companies')
        .update({
          status: 'pending_enrichment',
          locked_by: null,
          locked_at: null,
          next_retry_at: new Date(Date.now() + row.attempts * 30_000).toISOString(),
          error_message: res.error || 'Transient enrichment failure',
          updated_at: new Date().toISOString()
        })
        .eq('id', row.id);
    } else {
      await supabase
        .from('master_companies')
        .update({ locked_by: null, locked_at: null, next_retry_at: null })
        .eq('id', row.id);
    }
  } catch (err: any) {
    const canRetry = row.attempts < 3;
    await supabase
      .from('master_companies')
      .update({
        status: canRetry ? 'pending_enrichment' : 'failed',
        locked_by: null,
        locked_at: null,
        next_retry_at: canRetry ? new Date(Date.now() + row.attempts * 30_000).toISOString() : null,
        error_message: err?.message || 'Worker enrichment exception',
        updated_at: new Date().toISOString()
      })
      .eq('id', row.id);
  }
}

async function runDirectEnrichLoop(): Promise<void> {
  if (isShuttingDown) return;
  if (_directQueueAvailable === false) {
    schedule(runDirectEnrichLoop, IDLE_POLL_MS);
    return;
  }
  const freeSlots = WORKER_CONCURRENCY - activeDirect;
  if (freeSlots <= 0 || directClaimInFlight) {
    schedule(runDirectEnrichLoop, ACTIVE_REFILL_MS);
    return;
  }

  directClaimInFlight = true;
  let delay = IDLE_POLL_MS;
  try {
    const supabase = getServiceSupabase();
    const { data: claimed, error } = await supabase.rpc('claim_pending_companies', {
      p_worker_id: workerId,
      p_limit: freeSlots
    });
    if (error) {
      if (/could not find the function|does not exist/i.test(error.message)) {
        console.warn('[Worker] Migration 0003 not applied yet (claim_pending_companies missing); direct queue paused.');
        _directQueueAvailable = false;
      } else {
        console.warn('[Worker] claim_pending_companies error:', error.message);
      }
    } else {
      _directQueueAvailable = true;
      const allClaimed = (claimed || []) as Array<{ id: string; attempts: number; name: string }>;
      // Hard-cap strictly to freeSlots; immediately release any overflow back to pending_enrichment
      const currentFree = Math.max(0, WORKER_CONCURRENCY - activeDirect);
      const rows = allClaimed.slice(0, currentFree);
      const overflow = allClaimed.slice(currentFree);
      if (overflow.length > 0) {
        const overflowIds = overflow.map((r) => r.id);
        await supabase
          .from('master_companies')
          .update({ status: 'pending_enrichment', locked_by: null, locked_at: null })
          .in('id', overflowIds);
      }
      if (rows.length > 0) {
        // Refill fast when work is flowing
        _directQueueDidWork = true;
        delay = STAGE2_POLL_MS;
        rows.forEach((row, idx) => {
          activeDirect++;
          const staggerMs = idx * (20 + Math.floor(Math.random() * 30));
          void (async () => {
            if (staggerMs > 0) await new Promise((r) => setTimeout(r, staggerMs));
            if (isShuttingDown) {
              // Release unclaimed work back to queue cleanly
              await supabase
                .from('master_companies')
                .update({
                  status: 'pending_enrichment',
                  locked_by: null,
                  locked_at: null,
                  attempts: Math.max(0, row.attempts - 1)
                })
                .eq('id', row.id);
              return;
            }
            await processDirectCompany(row);
          })().finally(() => {
            activeDirect--;
          });
        });
      } else if (_directQueueDidWork && activeDirect === 0) {
        // Baseline enrichment batch just finished draining — refresh summary totals once
        _directQueueDidWork = false;
        const { error: refErr } = await supabase.rpc('refresh_metrics_summary', { p_client_id: null });
        if (!refErr) {
          console.log('[Worker] Baseline enrichment drained — refreshed metrics_summary automatically.');
        }
      }
    }
  } catch (err: any) {
    console.warn('[Worker] directEnrich loop error:', err?.message);
  } finally {
    directClaimInFlight = false;
  }
  schedule(runDirectEnrichLoop, delay);
}

// ── Lane 4: Parallel Stage 2A — Job Description Hydration + TypeSafe JEV ──
async function runStage2JobsLoop(): Promise<void> {
  if (isShuttingDown) return;
  if (_stage2JobsAvailable === false) {
    schedule(runStage2JobsLoop, IDLE_POLL_MS);
    return;
  }
  const freeSlots = STAGE2_JOB_CONCURRENCY - activeStage2Jobs;
  if (freeSlots <= 0) {
    schedule(runStage2JobsLoop, ACTIVE_REFILL_MS);
    return;
  }

  let delay = STAGE2_POLL_MS;
  try {
    const supabase = getServiceSupabase();
    const { data: claimed, error } = await supabase.rpc('claim_stage2_jobs', {
      p_limit: freeSlots
    });
    if (error) {
      if (/could not find the function|does not exist/i.test(error.message)) {
        _stage2JobsAvailable = false;
      } else {
        console.warn('[Worker] claim_stage2_jobs error:', error.message);
      }
    } else {
      _stage2JobsAvailable = true;
      const jobs = (claimed || []) as Array<{
        id: string;
        linkedin_job_id: string;
        title: string;
        company_name: string | null;
        location: string | null;
        description: string | null;
      }>;
      if (jobs.length > 0) {
        delay = STAGE2_POLL_MS;
        for (const j of jobs) {
          activeStage2Jobs++;
          void (async () => {
            const ok = await hydrateAndClassifyJobOnServer(j);
            // Only clear lock on success; on transient failure leave stage2_locked_at set
            // so Postgres gives it an automatic 10-minute backoff (max 3 attempts).
            if (ok) {
              await supabase.from('master_jobs').update({ stage2_locked_at: null }).eq('id', j.id);
            }
          })()
            .catch((err: any) => {
              console.warn(`[Worker] Stage 2A job error (${j.linkedin_job_id}):`, err?.message);
            })
            .finally(() => {
              activeStage2Jobs--;
            });
        }
      } else {
        delay = IDLE_POLL_MS;
      }
    }
  } catch (err: any) {
    console.warn('[Worker] stage2Jobs loop error:', err?.message);
  }
  schedule(runStage2JobsLoop, delay);
}

// ── Lane 5: Parallel Stage 2B — Gentle LeadOcean Roster Pulls (avoids 429) ──
async function runStage2RostersLoop(): Promise<void> {
  if (isShuttingDown) return;
  if (_stage2RostersAvailable === false) {
    schedule(runStage2RostersLoop, IDLE_POLL_MS);
    return;
  }
  const freeSlots = STAGE2_ROSTER_CONCURRENCY - activeStage2Rosters;
  if (freeSlots <= 0) {
    schedule(runStage2RostersLoop, ACTIVE_REFILL_MS);
    return;
  }

  let delay = STAGE2_POLL_MS;
  try {
    const supabase = getServiceSupabase();
    const { data: claimed, error } = await supabase.rpc('claim_stage2_roster_companies', {
      p_limit: freeSlots
    });
    if (error) {
      if (/could not find the function|does not exist/i.test(error.message)) {
        _stage2RostersAvailable = false;
      } else {
        console.warn('[Worker] claim_stage2_roster_companies error:', error.message);
      }
    } else {
      _stage2RostersAvailable = true;
      const companies = (claimed || []) as Array<{ id: string; name: string }>;
      if (companies.length > 0) {
        delay = STAGE2_POLL_MS;
        for (const c of companies) {
          activeStage2Rosters++;
          void (async () => {
            const res = await scanCompanyRosterServer(c.id, { clientId: null });
            // Clear lock only when scanned or safely skipped; on transient API error leave locked_at
            // set so claim_stage2_roster_companies backs off automatically for 15 minutes.
            if (res.success || res.skipped) {
              await supabase.from('master_companies').update({ locked_at: null }).eq('id', c.id);
            }
          })()
            .catch((err: any) => {
              console.warn(`[Worker] Stage 2B roster error (${c.name}):`, err?.message);
            })
            .finally(() => {
              activeStage2Rosters--;
            });
        }
      } else {
        delay = IDLE_POLL_MS;
      }
    }
  } catch (err: any) {
    console.warn('[Worker] stage2Rosters loop error:', err?.message);
  }
  schedule(runStage2RostersLoop, delay);
}

// ── Daily Maintenance: 7-day cleanup + 24h metrics_summary refresh ──────────
async function runDailyMaintenance(): Promise<void> {
  // Re-probe RPC availability so applying migrations unlocks lanes automatically
  _directQueueAvailable = null;
  _stage2JobsAvailable = null;
  _stage2RostersAvailable = null;
  _importsAvailable = null;
  const supabase = getServiceSupabase();

  try {
    let totalDeleted = 0;
    for (let i = 0; i < 5; i++) {
      const { data: deleted, error } = await supabase.rpc('cleanup_old_background_jobs', { p_days: 7 });
      if (error) break;
      const n = Number(deleted) || 0;
      totalDeleted += n;
      if (n < 10_000) break;
    }
    if (totalDeleted > 0) {
      console.log(`[Worker] Maintenance: purged ${totalDeleted} old background_jobs rows (>7d).`);
    }
  } catch (err: any) {
    console.warn('[Worker] Maintenance cleanup warning:', err?.message);
  }

  try {
    const { data: existing, error: selErr } = await supabase
      .from('metrics_summary')
      .select('refreshed_at')
      .eq('scope_key', 'global')
      .maybeSingle();

    if (selErr) return;
    const ageMs = existing?.refreshed_at ? Date.now() - Date.parse(existing.refreshed_at) : Infinity;
    if (ageMs >= 24 * 3600_000) {
      const { error: refErr } = await supabase.rpc('refresh_metrics_summary', { p_client_id: null });
      if (refErr) {
        console.warn('[Worker] Maintenance metrics refresh failed:', refErr.message);
      } else {
        console.log('[Worker] Maintenance: refreshed 24h metrics_summary.');
      }
    }
  } catch (err: any) {
    console.warn('[Worker] Maintenance metrics warning:', err?.message);
  }
}

console.log(
  `[SouronEye Worker] Starting 5-lane sliding pool (${workerId}, direct=${WORKER_CONCURRENCY}, stage2Jobs=${STAGE2_JOB_CONCURRENCY}, stage2Roster=${STAGE2_ROSTER_CONCURRENCY}, bgJobs=${BG_JOB_CONCURRENCY})...`
);
console.log(`[SouronEye Worker] AUTO_RADAR_WORKER_ENABLED=${env.AUTO_RADAR_WORKER_ENABLED}`);

startBackgroundScheduler();
schedule(runBgJobsLoop, 400);
schedule(runTamImportsLoop, 500);
schedule(runDirectEnrichLoop, 600);
schedule(runStage2JobsLoop, 1_200);
schedule(runStage2RostersLoop, 1_800);
schedule(() => void runDailyMaintenance(), 10_000);

const maintenanceTimer = setInterval(() => {
  if (!isShuttingDown) void runDailyMaintenance();
}, MAINTENANCE_INTERVAL_MS);

const heartbeatTimer = setInterval(() => {
  if (!isShuttingDown && totalInFlight() > 0) {
    console.log(
      `[Worker] Active lanes: direct=${activeDirect}/${WORKER_CONCURRENCY}, stage2Jobs=${activeStage2Jobs}/${STAGE2_JOB_CONCURRENCY}, stage2Roster=${activeStage2Rosters}/${STAGE2_ROSTER_CONCURRENCY}, bgJobs=${activeBgJobs}, imports=${activeImports}`
    );
  }
}, HEARTBEAT_INTERVAL_MS);

const shutdown = (sig: string) => {
  if (isShuttingDown) return;
  isShuttingDown = true;
  for (const t of activeTimers) clearTimeout(t);
  activeTimers.clear();
  clearInterval(maintenanceTimer);
  clearInterval(heartbeatTimer);
  console.log(`[SouronEye Worker] ${sig} received, draining ${totalInFlight()} active task(s)...`);
  const deadline = Date.now() + 20_000;
  const waitTimer = setInterval(() => {
    if (totalInFlight() <= 0 || Date.now() >= deadline) {
      clearInterval(waitTimer);
      console.log(`[SouronEye Worker] Exiting cleanly (remaining=${totalInFlight()}).`);
      process.exit(0);
    }
  }, 200);
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
