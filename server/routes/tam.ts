import fs from 'fs';
import path from 'path';
import express, { Router } from 'express';
import { z } from 'zod';
import { getServiceSupabase } from '../db.ts';
import { getServerEnv } from '../env.ts';
import { requireSuperAdmin, resolveScopedClientId, type AuthedRequest } from '../auth.ts';
import { ingestTamCompaniesServer } from '../services/tamIngestion.ts';
import { enrichCompanyServer } from '../services/enrichmentEngine.ts';
import { hasDatabaseUrl } from '../pgClient.ts';

export const tamRouter = Router();

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const UploadInitSchema = z.object({
  clientId: z.string().uuid().nullable().optional(),
  filename: z.string().trim().min(1).max(255),
  fileSizeBytes: z.number().int().nonnegative().max(10 * 1024 * 1024 * 1024) // up to 10 GB
});

function ensureUploadDir(): string {
  const dir = getServerEnv().TAM_UPLOAD_DIR || '/var/lib/souroneye/uploads';
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// ─── Server-Side Streaming CSV Upload Endpoints (Phase 3 COPY Pipeline) ──────
tamRouter.post('/tam/uploads/init', async (req: AuthedRequest, res) => {
  if (!hasDatabaseUrl()) {
    res.status(503).json({ error: 'Server streaming upload requires DATABASE_URL in .env' });
    return;
  }
  const parsed = UploadInitSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid upload init payload' });
    return;
  }

  const clientId = resolveScopedClientId(req, parsed.data.clientId);
  if (req.authUser?.role !== 'super_admin' && !clientId) {
    res.status(403).json({ error: 'Client workspace required' });
    return;
  }

  try {
    const uploadDir = ensureUploadDir();
    const safeBase = path.basename(parsed.data.filename).replace(/[^a-zA-Z0-9._-]+/g, '_');
    const supabase = getServiceSupabase();

    const { data: created, error } = await supabase
      .from('tam_imports')
      .insert({
        client_id: clientId,
        created_by: req.authUser?.sub && UUID_RE.test(req.authUser.sub) ? req.authUser.sub : null,
        filename: safeBase || 'tam_upload.csv',
        file_path: 'pending',
        file_size_bytes: parsed.data.fileSizeBytes,
        status: 'uploading'
      })
      .select('id')
      .single();

    if (error || !created?.id) {
      res.status(500).json({ error: error?.message || 'Failed to create upload session' });
      return;
    }

    const filePath = path.join(uploadDir, `${created.id}.csv`);
    await fs.promises.writeFile(filePath, Buffer.alloc(0));
    await supabase.from('tam_imports').update({ file_path: filePath }).eq('id', created.id);

    res.json({ success: true, uploadId: created.id, chunkSizeBytes: 8 * 1024 * 1024 });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Failed to initialize upload' });
  }
});

tamRouter.post(
  '/tam/uploads/:id/chunk',
  express.raw({ type: 'application/octet-stream', limit: '20mb' }),
  async (req: AuthedRequest, res) => {
    const uploadId = String(req.params.id || '').trim();
    if (!UUID_RE.test(uploadId)) {
      res.status(400).json({ error: 'Invalid upload ID' });
      return;
    }
    const buf = req.body;
    if (!Buffer.isBuffer(buf) || buf.length === 0) {
      res.status(400).json({ error: 'Empty upload chunk' });
      return;
    }

    const supabase = getServiceSupabase();
    const { data: imp, error } = await supabase
      .from('tam_imports')
      .select('id, client_id, file_path, bytes_received, status')
      .eq('id', uploadId)
      .maybeSingle();

    if (error || !imp) {
      res.status(404).json({ error: 'Upload session not found' });
      return;
    }
    if (req.authUser?.role !== 'super_admin' && imp.client_id !== req.authUser?.clientId) {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }
    if (imp.status !== 'uploading') {
      res.status(409).json({ error: `Upload is already ${imp.status}` });
      return;
    }

    try {
      await fs.promises.appendFile(imp.file_path, buf);
      const nextBytes = Number(imp.bytes_received || 0) + buf.length;
      await supabase
        .from('tam_imports')
        .update({ bytes_received: nextBytes, updated_at: new Date().toISOString() })
        .eq('id', uploadId);
      res.json({ success: true, bytesReceived: nextBytes });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Failed to write chunk' });
    }
  }
);

tamRouter.post('/tam/uploads/:id/complete', async (req: AuthedRequest, res) => {
  const uploadId = String(req.params.id || '').trim();
  if (!UUID_RE.test(uploadId)) {
    res.status(400).json({ error: 'Invalid upload ID' });
    return;
  }

  const supabase = getServiceSupabase();
  const { data: imp, error } = await supabase
    .from('tam_imports')
    .select('id, client_id, file_path, status')
    .eq('id', uploadId)
    .maybeSingle();

  if (error || !imp) {
    res.status(404).json({ error: 'Upload session not found' });
    return;
  }
  if (req.authUser?.role !== 'super_admin' && imp.client_id !== req.authUser?.clientId) {
    res.status(403).json({ error: 'Forbidden' });
    return;
  }
  if (imp.status !== 'uploading') {
    res.json({ success: true, uploadId, status: imp.status });
    return;
  }

  try {
    const stat = await fs.promises.stat(imp.file_path);
    await supabase
      .from('tam_imports')
      .update({
        status: 'queued',
        bytes_received: stat.size,
        file_size_bytes: stat.size,
        updated_at: new Date().toISOString()
      })
      .eq('id', uploadId);
    res.json({ success: true, uploadId, status: 'queued', fileSizeBytes: stat.size });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Uploaded file not found on server' });
  }
});

tamRouter.get('/tam/uploads/:id', async (req: AuthedRequest, res) => {
  const uploadId = String(req.params.id || '').trim();
  if (!UUID_RE.test(uploadId)) {
    res.status(400).json({ error: 'Invalid upload ID' });
    return;
  }
  const supabase = getServiceSupabase();
  const { data: imp, error } = await supabase
    .from('tam_imports')
    .select(
      'id, client_id, filename, file_size_bytes, bytes_received, status, processed_rows, total_rows, created_count, reused_count, linked_count, skipped_blacklisted, skipped_invalid, error_message, started_at, finished_at, created_at, updated_at'
    )
    .eq('id', uploadId)
    .maybeSingle();

  if (error || !imp) {
    res.status(404).json({ error: 'Upload session not found' });
    return;
  }
  if (req.authUser?.role !== 'super_admin' && imp.client_id !== req.authUser?.clientId) {
    res.status(403).json({ error: 'Forbidden' });
    return;
  }
  res.json({ import: imp });
});

tamRouter.get('/tam/uploads', async (req: AuthedRequest, res) => {
  const clientId = resolveScopedClientId(req, req.query.clientId as string | undefined);
  if (req.authUser?.role !== 'super_admin' && !clientId) {
    res.status(403).json({ error: 'Client workspace required' });
    return;
  }
  const supabase = getServiceSupabase();
  let q = supabase
    .from('tam_imports')
    .select(
      'id, client_id, filename, file_size_bytes, bytes_received, status, processed_rows, total_rows, created_count, reused_count, linked_count, skipped_blacklisted, skipped_invalid, error_message, created_at, finished_at'
    )
    .order('created_at', { ascending: false })
    .limit(10);
  if (clientId) q = q.eq('client_id', clientId);
  const { data, error } = await q;
  if (error) {
    res.status(500).json({ error: error.message });
    return;
  }
  res.json({ imports: data || [] });
});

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
  const enrichingQ = clientId
    ? supabase
        .from('master_companies')
        .select('id, name, status, updated_at, client_tams!inner(client_id)', { count: 'exact' })
        .eq('client_tams.client_id', clientId)
        .eq('status', 'enriching')
        .order('updated_at', { ascending: false })
        .limit(20)
    : supabase
        .from('master_companies')
        .select('id, name, status, updated_at', { count: 'exact' })
        .eq('status', 'enriching')
        .order('updated_at', { ascending: false })
        .limit(20);

  const recentQ = clientId
    ? supabase
        .from('master_companies')
        .select('id, name, status, error_message, active_jobs_count, contacts_count, updated_at, client_tams!inner(client_id)')
        .eq('client_tams.client_id', clientId)
        .in('status', ['active_pool', 'failed', 'blacklisted'])
        .order('updated_at', { ascending: false })
        .limit(25)
    : supabase
        .from('master_companies')
        .select('id, name, status, error_message, active_jobs_count, contacts_count, updated_at')
        .in('status', ['active_pool', 'failed', 'blacklisted'])
        .order('updated_at', { ascending: false })
        .limit(25);

  const [summaryRes, enrichingLiveRes, recentRes] = await Promise.all([
    supabase
      .from('metrics_summary')
      .select('active_pool_companies, pending_enrichment_companies, enriching_companies, failed_companies, blacklisted_companies, refreshed_at')
      .eq('scope_key', summaryKey)
      .maybeSingle(),
    enrichingQ,
    recentQ
  ]);

  const liveEnrichingRows = (enrichingLiveRes.data || []).map((r: any) => ({
    id: r.id,
    name: r.name,
    status: r.status,
    updated_at: r.updated_at
  }));
  const liveRecentRows = (recentRes.data || []).map((r: any) => ({
    id: r.id,
    name: r.name,
    status: r.status,
    error_message: r.error_message || null,
    active_jobs_count: Number(r.active_jobs_count) || 0,
    contacts_count: Number(r.contacts_count) || 0,
    updated_at: r.updated_at
  }));

  if (!summaryRes.error && summaryRes.data) {
    res.json({
      jobs: data || [],
      enrichingRows: liveEnrichingRows,
      recentRows: liveRecentRows,
      activeCompanies: Number(summaryRes.data.active_pool_companies) || 0,
      pendingCompanies: Number(summaryRes.data.pending_enrichment_companies) || 0,
      enrichingCompanies: enrichingLiveRes.count ?? liveEnrichingRows.length,
      failedCompanies: Number(summaryRes.data.failed_companies) || 0,
      blacklistedCompanies: Number(summaryRes.data.blacklisted_companies) || 0,
      countsRefreshedAt: summaryRes.data.refreshed_at || null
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

  const [pendingRes, failedRes] = await Promise.all([
    makeStatusCountQuery(['pending_enrichment']),
    makeStatusCountQuery(['failed'])
  ]);

  if (pendingRes.error) {
    res.status(500).json({ error: pendingRes.error.message });
    return;
  }

  res.json({
    jobs: data || [],
    enrichingRows: liveEnrichingRows,
    recentRows: liveRecentRows,
    activeCompanies: 0,
    pendingCompanies: pendingRes.count || 0,
    enrichingCompanies: enrichingLiveRes.count ?? liveEnrichingRows.length,
    failedCompanies: failedRes.count || 0,
    blacklistedCompanies: 0,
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
