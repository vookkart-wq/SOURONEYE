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
  const supabase = getServiceSupabase();

  let q = supabase
    .from('background_jobs')
    .select('id, job_type, client_id, status, progress, error_message, created_at, updated_at')
    .in('job_type', ['tam_ingest', 'company_enrich', 'job_hydrate_classify', 'roster_enrich'])
    .order('created_at', { ascending: false })
    .limit(50);

  if (clientId) q = q.eq('client_id', clientId);

  const { data, error } = await q;
  if (error) {
    res.status(500).json({ error: error.message });
    return;
  }

  const { count: pendingCompanies } = await supabase
    .from('master_companies')
    .select('id', { count: 'exact', head: true })
    .in('status', ['pending_enrichment', 'enriching']);

  res.json({ jobs: data || [], pendingCompanies: pendingCompanies || 0 });
});

tamRouter.post('/companies/:id/enrich', requireSuperAdmin, async (req, res) => {
  const companyId = String(req.params.id || '').trim();
  const result = await enrichCompanyServer(companyId);
  res.json(result);
});

tamRouter.post('/companies/enrich-pending', requireSuperAdmin, async (req, res) => {
  const limit = Math.min(Math.max(Number(req.body?.limit || 25), 1), 200);
  const includeFailed = Boolean(req.body?.includeFailed);
  const supabase = getServiceSupabase();

  const statuses = includeFailed ? ['pending_enrichment', 'failed'] : ['pending_enrichment'];
  const { data: rows } = await supabase
    .from('master_companies')
    .select('id')
    .in('status', statuses)
    .order('created_at', { ascending: true })
    .limit(limit);

  if (!rows || rows.length === 0) {
    res.json({ success: true, queued: 0 });
    return;
  }

  await supabase.from('background_jobs').insert(
    rows.map((r) => ({
      job_type: 'company_enrich',
      payload: { companyId: r.id },
      status: 'queued',
      priority: 2
    }))
  );

  res.json({ success: true, queued: rows.length });
});

tamRouter.patch('/companies/:id/status', requireSuperAdmin, async (req, res) => {
  const companyId = String(req.params.id || '').trim();
  const status = String(req.body?.status || '').trim();
  if (!['pending_enrichment', 'active_pool', 'blacklisted'].includes(status)) {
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
