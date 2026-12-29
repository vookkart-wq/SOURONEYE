import { getServerEnv } from './env.ts';
import { getServiceSupabase } from './db.ts';
import { enrichCompanyServer, hydrateAndClassifyJobOnServer } from './services/enrichmentEngine.ts';
import { scanCompanyRosterServer } from './services/leadOcean.ts';
import { startBackgroundScheduler } from './services/radarEngine.ts';
import { generateJobsExportCsv } from './services/exportService.ts';
import type { BackgroundJobRecord } from '../shared/types.ts';

const env = getServerEnv();
const workerId = `worker_${process.pid}_${Math.random().toString(36).slice(2, 7)}`;
const WORKER_CONCURRENCY = 50;
const IDLE_POLL_MS = 15_000;
const ACTIVE_POLL_MS = 250;

let isShuttingDown = false;
let activeInFlight = 0;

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

console.log(`[SouronEye Worker] Starting (${workerId}, concurrency=${WORKER_CONCURRENCY}, idlePollMs=${IDLE_POLL_MS})...`);
console.log(`[SouronEye Worker] AUTO_RADAR_WORKER_ENABLED=${env.AUTO_RADAR_WORKER_ENABLED}`);

startBackgroundScheduler();
scheduleNextPoll(500);

const shutdown = (sig: string) => {
  if (isShuttingDown) return;
  isShuttingDown = true;
  if (pollTimer) clearTimeout(pollTimer);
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
