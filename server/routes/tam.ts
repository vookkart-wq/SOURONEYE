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

  const [pendingRes, enrichingRes] = await Promise.all([
    makeStatusCountQuery(['pending_enrichment']),
    makeStatusCountQuery(['enriching'])
  ]);

  if (pendingRes.error) {
    res.status(500).json({ error: pendingRes.error.message });
    return;
  }

  res.json({
    jobs: data || [],
    pendingCompanies: pendingRes.count || 0,
    enrichingCompanies: enrichingRes.count || 0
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

  let statuses: string[];
  if (mode === 'failed') {
    statuses = ['failed'];
  } else if (mode === 'both') {
    statuses = ['pending_enrichment', 'failed'];
  } else if (mode === 'pending') {
    statuses = ['pending_enrichment'];
  } else {
    statuses = includeFailed ? ['pending_enrichment', 'failed'] : ['pending_enrichment'];
  }

  const limitParam = req.body?.limit;
  const isAll = limitParam === 'all';
  const numericLimit = isAll ? 5000 : Math.min(Math.max(Number(limitParam || 25), 1), 5000);
  const concurrency = req.body?.concurrency
    ? Math.min(Math.max(Number(req.body.concurrency), 1), 150)
    : undefined;

  const supabase = getServiceSupabase();

  let rows: Array<{ id: string }> = [];
  if (isAll) {
    let offset = 0;
    const PAGE = 1000;
    while (rows.length < 5000) {
      let q = clientId
        ? supabase
            .from('master_companies')
            .select('id, client_tams!inner(client_id)')
            .eq('client_tams.client_id', clientId)
        : supabase.from('master_companies').select('id');
      q = q
        .in('status', statuses)
        .order('created_at', { ascending: true })
        .range(offset, offset + PAGE - 1);
      const { data } = await q;
      if (!data || data.length === 0) break;
      rows.push(...data.map((r: any) => ({ id: r.id })));
      if (data.length < PAGE) break;
      offset += PAGE;
    }
  } else {
    let q = clientId
      ? supabase
          .from('master_companies')
          .select('id, client_tams!inner(client_id)')
          .eq('client_tams.client_id', clientId)
      : supabase.from('master_companies').select('id');
    q = q.in('status', statuses).order('created_at', { ascending: true }).limit(numericLimit);
    const { data } = await q;
    rows = (data || []).map((r: any) => ({ id: r.id }));
  }

  if (rows.length === 0) {
    res.json({ success: true, queued: 0, skippedAlreadyQueued: 0 });
    return;
  }

  // Deduplicate against ALL queued/running company_enrich jobs (paginated past PostgREST 1,000-row cap)
  const activeCompanyIds = new Set<string>();
  let activeOffset = 0;
  const ACTIVE_PAGE = 1000;
  while (true) {
    const { data: activeJobs, error: activeErr } = await supabase
      .from('background_jobs')
      .select('payload')
      .eq('job_type', 'company_enrich')
      .in('status', ['queued', 'running'])
      .order('id', { ascending: true })
      .range(activeOffset, activeOffset + ACTIVE_PAGE - 1);
    if (activeErr || !activeJobs || activeJobs.length === 0) break;
    for (const j of activeJobs) {
      const cid = String((j as any).payload?.companyId || '').trim();
      if (cid) activeCompanyIds.add(cid);
    }
    if (activeJobs.length < ACTIVE_PAGE) break;
    activeOffset += ACTIVE_PAGE;
  }

  const uniqueCandidateIds = Array.from(new Set(rows.map((r) => r.id)));
  const toQueueIds = uniqueCandidateIds.filter((id) => !activeCompanyIds.has(id));
  const skippedAlreadyQueued = uniqueCandidateIds.length - toQueueIds.length;

  if (toQueueIds.length > 0) {
    const inserts = toQueueIds.map((id) => ({
      job_type: 'company_enrich',
      client_id: clientId,
      payload: concurrency ? { companyId: id, concurrency } : { companyId: id },
      status: 'queued',
      priority: 2
    }));
    for (let i = 0; i < inserts.length; i += 200) {
      await supabase.from('background_jobs').insert(inserts.slice(i, i + 200));
    }
  }

  res.json({ success: true, queued: toQueueIds.length, skippedAlreadyQueued });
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
