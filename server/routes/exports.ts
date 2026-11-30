import { Router } from 'express';
import { getServiceSupabase } from '../db.ts';
import { resolveScopedClientId, type AuthedRequest } from '../auth.ts';
import { generateJobsExportCsv } from '../services/exportService.ts';

export const exportsRouter = Router();

exportsRouter.get('/exports', async (req: AuthedRequest, res) => {
  const clientId = resolveScopedClientId(req, req.query.clientId as string | undefined);
  const supabase = getServiceSupabase();

  let q = supabase
    .from('client_exports')
    .select('id, client_id, name, export_type, status, row_count, metadata, error_message, created_at, completed_at')
    .order('created_at', { ascending: false })
    .limit(50);

  if (clientId) q = q.eq('client_id', clientId);

  const { data, error } = await q;
  if (error) {
    res.status(500).json({ error: error.message });
    return;
  }
  res.json({ exports: data || [] });
});

exportsRouter.post('/exports', async (req: AuthedRequest, res) => {
  const clientId = resolveScopedClientId(req, req.body?.clientId);
  const name = String(req.body?.name || `Jobs Export ${new Date().toISOString().slice(0, 10)}`).trim();
  const jobIds = Array.isArray(req.body?.jobIds) ? req.body.jobIds.map(String) : [];

  if (jobIds.length === 0) {
    res.status(400).json({ error: 'Select at least one job to export' });
    return;
  }

  const supabase = getServiceSupabase();
  const { data: created, error } = await supabase
    .from('client_exports')
    .insert({
      client_id: clientId,
      name,
      export_type: 'jobs_csv',
      status: 'processing',
      row_count: jobIds.length,
      metadata: { jobCount: jobIds.length }
    })
    .select()
    .single();

  if (error || !created) {
    res.status(500).json({ error: error?.message || 'Could not queue export' });
    return;
  }

  // Generate asynchronously in background
  generateJobsExportCsv(created.id, jobIds, clientId).catch((err) => {
    console.error('[Exports] Background CSV generation failed:', err);
  });

  res.json({ success: true, exportItem: created });
});

exportsRouter.get('/exports/:id/download', async (req: AuthedRequest, res) => {
  const exportId = String(req.params.id || '').trim();
  const supabase = getServiceSupabase();

  const { data: row, error } = await supabase
    .from('client_exports')
    .select('*')
    .eq('id', exportId)
    .maybeSingle();

  if (error || !row) {
    res.status(404).json({ error: 'Export not found' });
    return;
  }

  if (req.authUser?.role !== 'super_admin' && row.client_id !== req.authUser?.clientId) {
    res.status(403).json({ error: 'Forbidden' });
    return;
  }

  if (row.status !== 'completed' || !row.csv_content) {
    res.status(409).json({ error: 'Export is not ready yet' });
    return;
  }

  const safeFilename = row.name.replace(/[^a-zA-Z0-9._-]+/g, '_') + '.csv';
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${safeFilename}"`);
  res.send(row.csv_content);
});

exportsRouter.delete('/exports/:id', async (req: AuthedRequest, res) => {
  const exportId = String(req.params.id || '').trim();
  const supabase = getServiceSupabase();

  const { data: row } = await supabase.from('client_exports').select('client_id').eq('id', exportId).maybeSingle();
  if (!row) {
    res.status(404).json({ error: 'Export not found' });
    return;
  }
  if (req.authUser?.role !== 'super_admin' && row.client_id !== req.authUser?.clientId) {
    res.status(403).json({ error: 'Forbidden' });
    return;
  }

  await supabase.from('client_exports').delete().eq('id', exportId);
  res.json({ success: true });
});
