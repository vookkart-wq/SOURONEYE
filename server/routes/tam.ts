import { Router } from 'express';
import { z } from 'zod';
import { getServiceSupabase } from '../db.ts';
import { requireSuperAdmin, resolveScopedClientId, type AuthedRequest } from '../auth.ts';
import { ingestTamCompaniesServer } from '../services/tamIngestion.ts';
import { enrichCompanyServer } from '../services/enrichmentEngine.ts';

export const tamRouter = Router();

const TamIngestSchema = z.object({
  clientId: z.string().uuid().nullable().optional(),
  rows: z
    .array(
      z.object({
        name: z.string().optional(),
        domain: z.string().optional(),
        linkedin_url: z.string().optional(),
        employee_range: z.string().optional()
      })
    )
    .min(1)
    .max(10_000)
});

tamRouter.post('/tam/ingest', async (req: AuthedRequest, res) => {
  const parsed = TamIngestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid TAM payload' });
    return;
  }

  const clientId = resolveScopedClientId(req, parsed.data.clientId);
  if (req.authUser?.role !== 'super_admin' && !clientId) {
    res.status(403).json({ error: 'Client workspace required' });
    return;
  }

  try {
    const summary = await ingestTamCompaniesServer(parsed.data.rows, clientId);
    res.json({ success: true, ...summary });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'TAM ingestion failed' });
  }
});

tamRouter.get('/tam/jobs', async (req: AuthedRequest, res) => {
  const clientId = resolveScopedClientId(req, req.query.clientId as string | undefined);
  if (req.authUser?.role !== 'super_admin' && !clientId) {
    res.status(403).json({ error: 'Workspace access required' });
    return;
  }
  const supabase = getServiceSupabase();

  let q = supabase
    .from('background_jobs')
    .select('id, job_type, client_id, payload, status, progress, error_message, created_at, updated_at')
    .in('job_type', ['tam_ingest', 'company_enrich', 'job_hydrate_classify', 'roster_enrich'])
    .order('created_at', { ascending: false })
    .limit(50);

  if (clientId) q = q.eq('client_id', clientId);

  const { data, error } = await q;
  if (error) {
    res.status(500).json({ error: error.message });
    return;
  }

  const summaryKey = clientId || 'global';
  const { data: summaryRow, error: summaryErr } = await supabase
    .from('metrics_summary')
    .select('pending_enrichment_companies, enriching_companies, failed_companies, refreshed_at')
    .eq('scope_key', summaryKey)
    .maybeSingle();

  if (!summaryErr && summaryRow) {
    res.json({
      jobs: data || [],
      pendingCompanies: Number(summaryRow.pending_enrichment_companies) || 0,
      enrichingCompanies: Number(summaryRow.enriching_companies) || 0,
      failedCompanies: Number(summaryRow.failed_companies) || 0,
      countsRefreshedAt: summaryRow.refreshed_at || null
    });
    return;
  }

  // Fallback before migration 0003 is applied
  const makeStatusCountQuery = (statuses: string[]) =>
    clientId
      ? supabase
          .from('master_companies')
          .select('id, client_tams!inner(client_id)', { count: 'exact', head: true })
          .eq('client_tams.client_id', clientId)
          .in('status', statuses)
      : supabase
          .from('master_companies')
          .select('id', { count: 'exact', head: true })
          .in('status', statuses);

  const [pendingRes, enrichingRes, failedRes] = await Promise.all([
    makeStatusCountQuery(['pending_enrichment']),
    makeStatusCountQuery(['enriching']),
    makeStatusCountQuery(['failed'])
  ]);

  if (pendingRes.error) {
    res.status(500).json({ error: pendingRes.error.message });
    return;
  }

  res.json({
    jobs: data || [],
    pendingCompanies: pendingRes.count || 0,
    enrichingCompanies: enrichingRes.count || 0,
    failedCompanies: failedRes.count || 0,
    countsRefreshedAt: null
  });
});

tamRouter.post('/companies/:id/enrich', requireSuperAdmin, async (req, res) => {
  const companyId = String(req.params.id || '').trim();
  const result = await enrichCompanyServer(companyId);
  res.json(result);
});

tamRouter.post('/companies/enrich-pending', requireSuperAdmin, async (req: AuthedRequest, res) => {
  const clientId = resolveScopedClientId(req, req.body?.clientId as string | undefined);
  const mode = req.body?.mode as 'pending' | 'failed' | 'both' | undefined;
  const includeFailed = Boolean(req.body?.includeFailed);

  const shouldResetFailed =
    mode === 'failed' || mode === 'both' || (!mode && includeFailed);
  const limitParam = req.body?.limit;
  const isAll = limitParam === 'all';
  const numericLimit = isAll ? null : Math.min(Math.max(Number(limitParam || 50), 1), 100_000);

  const supabase = getServiceSupabase();

  // Direct master_companies queue: workers automatically claim all status='pending_enrichment' rows.
  // For failed retries, flip failed companies back to pending_enrichment with cleared lock/retry state.
  let requeuedFailed = 0;
  if (shouldResetFailed) {
    const resetPatch = {
      status: 'pending_enrichment',
      error_message: null,
      locked_by: null,
      locked_at: null,
      next_retry_at: null,
      attempts: 0,
      updated_at: new Date().toISOString()
    };

    if (!clientId && isAll) {
      let { error, count } = await supabase
        .from('master_companies')
        .update(resetPatch, { count: 'exact' })
        .eq('status', 'failed');
      if (error && /column .* does not exist/i.test(error.message)) {
        const fallback = await supabase
          .from('master_companies')
          .update({ status: 'pending_enrichment', error_message: null, updated_at: resetPatch.updated_at }, { count: 'exact' })
          .eq('status', 'failed');
        error = fallback.error;
        count = fallback.count;
      }
      if (error) {
        res.status(500).json({ error: error.message });
        return;
      }
      requeuedFailed = count || 0;
    } else {
      const BATCH = 1000;
      let offset = 0;
      let processed = 0;
      while (numericLimit === null || processed < numericLimit) {
        const take = numericLimit === null ? BATCH : Math.min(BATCH, numericLimit - processed);
        let q = clientId
          ? supabase
              .from('master_companies')
              .select('id, client_tams!inner(client_id)')
              .eq('client_tams.client_id', clientId)
          : supabase.from('master_companies').select('id');
        q = q.eq('status', 'failed').order('created_at', { ascending: true }).range(offset, offset + take - 1);
        const { data } = await q;
        if (!data || data.length === 0) break;
        const ids = Array.from(new Set(data.map((r: any) => String(r.id))));
        let { error } = await supabase.from('master_companies').update(resetPatch).in('id', ids);
        if (error && /column .* does not exist/i.test(error.message)) {
          const fallback = await supabase
            .from('master_companies')
            .update({ status: 'pending_enrichment', error_message: null, updated_at: resetPatch.updated_at })
            .in('id', ids);
          error = fallback.error;
        }
        if (error) {
          res.status(500).json({ error: error.message });
          return;
        }
        requeuedFailed += ids.length;
        processed += data.length;
        if (data.length < take) break;
        // Since updated rows leave status='failed', keep offset=0
        offset = 0;
      }
    }
  }

  // Also ensure any pending_enrichment rows with stale next_retry_at become immediately claimable
  if (mode !== 'failed') {
    await supabase
      .from('master_companies')
      .update({ next_retry_at: null, locked_by: null, locked_at: null })
      .eq('status', 'pending_enrichment')
      .not('next_retry_at', 'is', null)
      .then(() => {}, () => {});
  }

  res.json({
    success: true,
    queued: requeuedFailed,
    requeuedFailed,
    directQueue: true,
    skippedAlreadyQueued: 0,
    message:
      mode === 'failed'
        ? `Reset ${requeuedFailed} failed companies back to pending_enrichment; worker picks them up automatically.`
        : `Direct queue active${requeuedFailed ? ` (${requeuedFailed} failed reset)` : ''}; worker continuously processes pending_enrichment companies.`
  });
});

tamRouter.patch('/companies/:id/status', requireSuperAdmin, async (req, res) => {
  const companyId = String(req.params.id || '').trim();
  const status = String(req.body?.status || '').trim();
  if (!['pending_enrichment', 'active_pool', 'failed', 'blacklisted'].includes(status)) {
    res.status(400).json({ error: 'Invalid status' });
    return;
  }
  const supabase = getServiceSupabase();
  const { error } = await supabase
    .from('master_companies')
    .update({ status, updated_at: new Date().toISOString() })
    .eq('id', companyId);

  if (error) {
    res.status(500).json({ error: error.message });
    return;
  }
  res.json({ success: true });
});
