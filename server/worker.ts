import { getServerEnv } from './env.ts';
import { getServiceSupabase } from './db.ts';
import { enrichCompanyServer, hydrateAndClassifyJobOnServer } from './services/enrichmentEngine.ts';
import { scanCompanyRosterServer } from './services/leadOcean.ts';
import { startBackgroundScheduler } from './services/radarEngine.ts';
import type { BackgroundJobRecord } from '../shared/types.ts';

const env = getServerEnv();
const workerId = `worker_${process.pid}_${Math.random().toString(36).slice(2, 7)}`;
const WORKER_CONCURRENCY = 50;

async function processSingleBackgroundJob(job: BackgroundJobRecord): Promise<void> {
  const supabase = getServiceSupabase();
  try {
    if (job.job_type === 'company_enrich') {
      const companyId = String(job.payload?.companyId || '');
      const res = await enrichCompanyServer(companyId);
      await supabase
        .from('background_jobs')
        .update({
          status: res.success ? 'completed' : 'failed',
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
        .select('id, linkedin_job_id, title, company_name, location')
        .eq('id', jobId)
        .maybeSingle();
      if (!jobRow) {
        await supabase
          .from('background_jobs')
          .update({ status: 'completed', result: { skipped: true } })
          .eq('id', job.id);
        return;
      }
      const ok = await hydrateAndClassifyJobOnServer(jobRow);
      await supabase
        .from('background_jobs')
        .update({
          status: ok ? 'completed' : 'failed',
          result: { ok },
          updated_at: new Date().toISOString()
        })
        .eq('id', job.id);
      return;
    }

    if (job.job_type === 'roster_enrich') {
      const companyId = String(job.payload?.companyId || '');
      const res = await scanCompanyRosterServer(companyId, { clientId: job.client_id });
      await supabase
        .from('background_jobs')
        .update({
          status: res.success ? 'completed' : 'failed',
          result: res,
          error_message: res.reason || null,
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
  }
}

let polling = false;
async function drainBackgroundQueue(): Promise<void> {
  if (polling) return;
  polling = true;
  try {
    const supabase = getServiceSupabase();
    while (true) {
      const { data: claimed, error } = await supabase.rpc('claim_background_jobs', {
        p_worker_id: workerId,
        p_job_types: ['company_enrich', 'job_hydrate_classify', 'roster_enrich'],
        p_limit: WORKER_CONCURRENCY
      });

      if (error || !claimed || claimed.length === 0) break;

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
}

console.log(`[SouronEye Worker] Starting (${workerId}, concurrency=${WORKER_CONCURRENCY})...`);
console.log(`[SouronEye Worker] AUTO_RADAR_WORKER_ENABLED=${env.AUTO_RADAR_WORKER_ENABLED}`);

startBackgroundScheduler();
drainBackgroundQueue().catch(() => {});
setInterval(() => {
  drainBackgroundQueue().catch(() => {});
}, 2000);

const shutdown = (sig: string) => {
  console.log(`[SouronEye Worker] ${sig} received, exiting.`);
  process.exit(0);
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
