import { getServerEnv } from './env.ts';
import { getServiceSupabase } from './db.ts';
import { enrichCompanyServer, hydrateAndClassifyJobOnServer } from './services/enrichmentEngine.ts';
import { scanCompanyRosterServer } from './services/leadOcean.ts';
import { startBackgroundScheduler } from './services/radarEngine.ts';
import { generateJobsExportCsv } from './services/exportService.ts';
import { processTamImportFile, type TamImportRow } from './services/tamStreamIngest.ts';
import type { BackgroundJobRecord } from '../shared/types.ts';

const env = getServerEnv();
const workerId = `worker_${process.pid}_${Math.random().toString(36).slice(2, 7)}`;
const WORKER_CONCURRENCY = Math.min(Math.max(Number(env.WORKER_CONCURRENCY || 50) || 50, 1), 200);
const STAGE2_JOB_CONCURRENCY = Math.min(Math.max(Number(env.STAGE2_JOB_CONCURRENCY || 8) || 8, 1), 50);
const STAGE2_ROSTER_CONCURRENCY = Math.min(Math.max(Number(env.STAGE2_ROSTER_CONCURRENCY || 3) || 3, 1), 20);
const IDLE_POLL_MS = 15_000;
const ACTIVE_POLL_MS = 250;
const MAINTENANCE_INTERVAL_MS = 60 * 60_000; // check hourly; refresh summary once every 24h

let isShuttingDown = false;
let activeInFlight = 0;
let _directQueueAvailable: boolean | null = null;
let _stage2Available: boolean | null = null;

function isPermanentFailureMessage(msg?: string | null): boolean {
  if (!msg) return false;
  return /404|not found|blacklisted|deleted profile|missing valid linkedin|unsupported job type|missing payload/i.test(msg);
}

async function processSingleBackgroundJob(job: BackgroundJobRecord): Promise<void> {
  const supabase = getServiceSupabase();
  activeInFlight++;
  try {
    if (job.job_type === 'company_enrich') {
      const companyId = String(job.payload?.companyId || '');
      await supabase
        .from('background_jobs')
        .update({ progress: { stage: 'enriching', companyId }, updated_at: new Date().toISOString() })
        .eq('id', job.id);
      const res = await enrichCompanyServer(companyId);
      if (!res.success && !isPermanentFailureMessage(res.error) && job.attempts < job.max_attempts) {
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
    await supabase
      .from('background_jobs')
      .update({
        status: canRetry ? 'queued' : 'failed',
        run_after: canRetry ? new Date(Date.now() + job.attempts * 30_000).toISOString() : undefined,
        locked_by: null,
        locked_at: null,
        error_message: err?.message || 'Worker exception',
        updated_at: new Date().toISOString()
      })
      .eq('id', job.id);
  } finally {
    activeInFlight--;
  }
}

let polling = false;
let pollTimer: NodeJS.Timeout | null = null;

async function drainDirectCompanyQueue(): Promise<boolean> {
  if (_directQueueAvailable === false || isShuttingDown) return false;
  const supabase = getServiceSupabase();
  let processedAny = false;

  while (!isShuttingDown) {
    const { data: claimed, error } = await supabase.rpc('claim_pending_companies', {
      p_worker_id: workerId,
      p_limit: WORKER_CONCURRENCY
    });
    if (error) {
      if (/could not find the function|does not exist/i.test(error.message)) {
        console.warn('[Worker] Migration 0003 not applied yet (claim_pending_companies missing); direct queue paused.');
        _directQueueAvailable = false;
      } else {
        console.warn('[Worker] claim_pending_companies error:', error.message);
      }
      break;
    }
    _directQueueAvailable = true;
    const rows = (claimed || []) as Array<{ id: string; attempts: number; name: string }>;
    if (rows.length === 0) break;

    processedAny = true;
    await Promise.all(
      rows.map(async (row, idx) => {
        if (idx > 0) {
          await new Promise((r) => setTimeout(r, idx * (25 + Math.floor(Math.random() * 35))));
        }
        activeInFlight++;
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
        } finally {
          activeInFlight--;
        }
      })
    );

    if (rows.length < WORKER_CONCURRENCY) break;
  }

  return processedAny;
}

async function drainStage2Pipelines(): Promise<boolean> {
  if (_stage2Available === false || isShuttingDown) return false;
  const supabase = getServiceSupabase();
  let processedAny = false;

  // Stage 2A: hydrate full LinkedIn descriptions & classify with TypeSafe JEV
  const { data: jobRows, error: jobErr } = await supabase.rpc('claim_stage2_jobs', {
    p_limit: STAGE2_JOB_CONCURRENCY
  });
  if (jobErr) {
    if (/could not find the function|does not exist/i.test(jobErr.message)) {
      _stage2Available = false;
      return false;
    }
    console.warn('[Worker] claim_stage2_jobs error:', jobErr.message);
  } else {
    _stage2Available = true;
    const jobs = (jobRows || []) as Array<{
      id: string;
      linkedin_job_id: string;
      title: string;
      company_name: string | null;
      location: string | null;
      description: string | null;
    }>;
    if (jobs.length > 0) {
      processedAny = true;
      await Promise.all(
        jobs.map(async (j) => {
          activeInFlight++;
          try {
            await hydrateAndClassifyJobOnServer(j);
          } finally {
            await supabase.from('master_jobs').update({ stage2_locked_at: null }).eq('id', j.id);
            activeInFlight--;
          }
        })
      );
    }
  }

  // Stage 2B: pull LeadOcean employee rosters gently (avoids 429 rate limits)
  const { data: rosterRows, error: rosterErr } = await supabase.rpc('claim_stage2_roster_companies', {
    p_limit: STAGE2_ROSTER_CONCURRENCY
  });
  if (rosterErr && !/could not find the function|does not exist/i.test(rosterErr.message)) {
    console.warn('[Worker] claim_stage2_roster_companies error:', rosterErr.message);
  } else if (rosterRows && rosterRows.length > 0) {
    processedAny = true;
    await Promise.all(
      (rosterRows as Array<{ id: string; name: string }>).map(async (c) => {
        activeInFlight++;
        try {
          await scanCompanyRosterServer(c.id, { clientId: null });
        } catch (err: any) {
          console.warn(`[Worker] Stage 2 roster failed (${c.name}):`, err?.message);
        } finally {
          await supabase.from('master_companies').update({ locked_at: null }).eq('id', c.id);
          activeInFlight--;
        }
      })
    );
  }

  return processedAny;
}

async function runDailyMaintenance(): Promise<void> {
  // Re-probe 0003 RPC availability so deploying SQL unlocks queues automatically
  _directQueueAvailable = null;
  _stage2Available = null;
  const supabase = getServiceSupabase();

  // 1. Auto-purge completed/failed background_jobs older than 7 days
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

  // 2. Refresh 24-hour metrics_summary table only if missing or >= 24h old
  try {
    const { data: existing, error: selErr } = await supabase
      .from('metrics_summary')
      .select('refreshed_at')
      .eq('scope_key', 'global')
      .maybeSingle();

    if (selErr) return; // migration 0003 not run yet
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

async function drainTamImports(): Promise<boolean> {
  if (isShuttingDown) return false;
  const supabase = getServiceSupabase();
  const { data, error } = await supabase.rpc('claim_pending_tam_imports', {
    p_worker_id: workerId,
    p_limit: 1
  });
  if (error) {
    if (!/could not find the function|does not exist/i.test(error.message)) {
      console.warn('[Worker] claim_pending_tam_imports error:', error.message);
    }
    return false;
  }
  const rows = (data || []) as TamImportRow[];
  if (rows.length === 0) return false;
  activeInFlight++;
  try {
    await processTamImportFile(rows[0]);
  } finally {
    activeInFlight--;
  }
  return true;
}

async function drainBackgroundQueue(): Promise<boolean> {
  if (polling || isShuttingDown) return false;
  polling = true;
  let processedAny = false;
  try {
    const supabase = getServiceSupabase();
    while (!isShuttingDown) {
      const { data: claimed, error } = await supabase.rpc('claim_background_jobs', {
        p_worker_id: workerId,
        p_job_types: ['company_enrich', 'job_hydrate_classify', 'roster_enrich', 'export_csv'],
        p_limit: WORKER_CONCURRENCY
      });

      if (error || !claimed || claimed.length === 0) break;

      processedAny = true;
      const jobs = claimed as BackgroundJobRecord[];
      await Promise.all(
        jobs.map(async (j, idx) => {
          if (idx > 0) {
            await new Promise((r) => setTimeout(r, idx * (25 + Math.floor(Math.random() * 35))));
          }
          await processSingleBackgroundJob(j);
        })
      );

      if (jobs.length < WORKER_CONCURRENCY) break;
    }

    const importAny = await drainTamImports();
    const directAny = await drainDirectCompanyQueue();
    const stage2Any = await drainStage2Pipelines();
    processedAny = processedAny || importAny || directAny || stage2Any;
  } catch (err: any) {
    console.warn('[Worker] Queue poll error:', err?.message);
  } finally {
    polling = false;
  }
  return processedAny;
}

function scheduleNextPoll(delayMs: number): void {
  if (isShuttingDown) return;
  pollTimer = setTimeout(async () => {
    const hadWork = await drainBackgroundQueue().catch(() => false);
    scheduleNextPoll(hadWork ? ACTIVE_POLL_MS : IDLE_POLL_MS);
  }, delayMs);
}

console.log(
  `[SouronEye Worker] Starting (${workerId}, concurrency=${WORKER_CONCURRENCY}, stage2Jobs=${STAGE2_JOB_CONCURRENCY}, stage2Roster=${STAGE2_ROSTER_CONCURRENCY}, idlePollMs=${IDLE_POLL_MS})...`
);
console.log(`[SouronEye Worker] AUTO_RADAR_WORKER_ENABLED=${env.AUTO_RADAR_WORKER_ENABLED}`);

startBackgroundScheduler();
scheduleNextPoll(500);
setTimeout(() => runDailyMaintenance().catch(() => {}), 10_000);
const maintenanceTimer = setInterval(() => {
  if (!isShuttingDown) runDailyMaintenance().catch(() => {});
}, MAINTENANCE_INTERVAL_MS);

const shutdown = (sig: string) => {
  if (isShuttingDown) return;
  isShuttingDown = true;
  if (pollTimer) clearTimeout(pollTimer);
  clearInterval(maintenanceTimer);
  console.log(`[SouronEye Worker] ${sig} received, draining ${activeInFlight} active job(s)...`);
  const deadline = Date.now() + 15_000;
  const waitTimer = setInterval(() => {
    if (activeInFlight <= 0 || Date.now() >= deadline) {
      clearInterval(waitTimer);
      console.log(`[SouronEye Worker] Exiting cleanly (remaining=${activeInFlight}).`);
      process.exit(0);
    }
  }, 200);
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
