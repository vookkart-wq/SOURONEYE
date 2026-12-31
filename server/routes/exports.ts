import { Router } from 'express';
import { getServiceSupabase } from '../db.ts';
import { resolveScopedClientId, type AuthedRequest } from '../auth.ts';
import { generateJobsExportCsv } from '../services/exportService.ts';
import { buildStyledXlsxBufferFromCsv } from '../services/exportFormatter.ts';

export const exportsRouter = Router();

exportsRouter.get('/exports', async (req: AuthedRequest, res) => {
  const clientId = resolveScopedClientId(req, req.query.clientId as string | undefined);
  if (req.authUser?.role !== 'super_admin' && !clientId) {
    res.status(403).json({ error: 'Workspace access required' });
    return;
  }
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
  if (req.authUser?.role !== 'super_admin' && !clientId) {
    res.status(403).json({ error: 'Workspace access required' });
    return;
  }
  const name = String(req.body?.name || `Jobs Export ${new Date().toISOString().slice(0, 10)}`).trim();
  const jobIds: string[] = Array.from(
    new Set<string>(Array.isArray(req.body?.jobIds) ? req.body.jobIds.map(String).filter(Boolean) : [])
  );

  if (jobIds.length === 0) {
    res.status(400).json({ error: 'Select at least one job to export' });
    return;
  }

  const supabase = getServiceSupabase();

  // Verify every requested job belongs to the caller's workspace TAM for non-super_admin users
  if (req.authUser?.role !== 'super_admin' && clientId) {
    const allowedJobIds = new Set<string>();
    const jobCompanyIds = new Map<string, string>();
    for (let i = 0; i < jobIds.length; i += 500) {
      const slice = jobIds.slice(i, i + 500);
      const { data: jobsRows, error: jErr } = await supabase
        .from('master_jobs')
        .select('id, company_id')
        .in('id', slice);
      if (jErr) {
        res.status(500).json({ error: jErr.message });
        return;
      }
      for (const j of jobsRows || []) {
        jobCompanyIds.set(j.id, j.company_id);
      }
    }
    const distinctCompanyIds = Array.from(new Set(jobCompanyIds.values()));
    const allowedCompanyIds = new Set<string>();
    for (let i = 0; i < distinctCompanyIds.length; i += 500) {
      const slice = distinctCompanyIds.slice(i, i + 500);
      const { data: tamRows, error: tErr } = await supabase
        .from('client_tams')
        .select('company_id')
        .eq('client_id', clientId)
        .in('company_id', slice);
      if (tErr) {
        res.status(500).json({ error: tErr.message });
        return;
      }
      for (const t of tamRows || []) allowedCompanyIds.add(t.company_id);
    }
    for (const [jid, cid] of jobCompanyIds.entries()) {
      if (allowedCompanyIds.has(cid)) allowedJobIds.add(jid);
    }
    if (allowedJobIds.size !== jobIds.length) {
      res.status(403).json({ error: 'Access denied: one or more selected jobs are outside your workspace TAM' });
      return;
    }
  }

  const { data: created, error } = await supabase
    .from('client_exports')
    .insert({
      client_id: clientId,
      name,
      export_type: 'jobs_csv',
      status: 'processing',
      row_count: jobIds.length,
      metadata: { jobCount: jobIds.length, jobs_count: jobIds.length, jobIds }
    })
    .select()
    .single();

  if (error || !created) {
    res.status(500).json({ error: error?.message || 'Could not queue export' });
    return;
  }

  // Enqueue persistent export_csv job in background_jobs for worker.ts
  const { data: bgJob, error: bgErr } = await supabase
    .from('background_jobs')
    .insert({
      job_type: 'export_csv',
      client_id: clientId,
      payload: { exportId: created.id, jobIds },
      status: 'queued',
      priority: 2
    })
    .select('id')
    .maybeSingle();

  if (bgErr || !bgJob?.id) {
    // Fallback to in-process generation if background_jobs enqueue failed
    generateJobsExportCsv(created.id, jobIds, clientId).catch((err) => {
      console.error('[Exports] Fallback CSV generation failed:', err);
    });
  } else {
    // Resilience guard: if no separate worker claims the job within 10s, atomically claim and run in-process
    const timer = setTimeout(async () => {
      try {
        const { data: claimed } = await supabase
          .from('background_jobs')
          .update({
            status: 'running',
            locked_by: `api_fallback_${process.pid}`,
            locked_at: new Date().toISOString(),
            updated_at: new Date().toISOString()
          })
          .eq('id', bgJob.id)
          .eq('status', 'queued')
          .select('id')
          .maybeSingle();

        if (!claimed) return;

        await generateJobsExportCsv(created.id, jobIds, clientId);
        // Inspect actual export status so failed exports are never falsely marked 'completed'
        const { data: afterExport } = await supabase
          .from('client_exports')
          .select('status, error_message')
          .eq('id', created.id)
          .maybeSingle();

        if (afterExport?.status === 'failed') {
          await supabase
            .from('background_jobs')
            .update({
              status: 'failed',
              error_message: afterExport.error_message || 'Export failed',
              updated_at: new Date().toISOString()
            })
            .eq('id', bgJob.id);
        } else {
          await supabase
            .from('background_jobs')
            .update({ status: 'completed', updated_at: new Date().toISOString() })
            .eq('id', bgJob.id);
        }
      } catch (err: any) {
        await supabase
          .from('background_jobs')
          .update({
            status: 'failed',
            error_message: err?.message || 'API fallback export failed',
            updated_at: new Date().toISOString()
          })
          .eq('id', bgJob.id);
      }
    }, 10_000);
    if (typeof timer.unref === 'function') timer.unref();
  }

  res.json({ success: true, exportItem: created, backgroundJobId: bgJob?.id || null });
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

  if (
    req.authUser?.role !== 'super_admin' &&
    (!req.authUser?.clientId || !row.client_id || row.client_id !== req.authUser.clientId)
  ) {
    res.status(403).json({ error: 'Forbidden' });
    return;
  }

  if (row.status !== 'completed' || !row.csv_content) {
    res.status(409).json({ error: 'Export is not ready yet' });
    return;
  }

  const format = String(req.query.format || 'csv').toLowerCase() === 'xlsx' ? 'xlsx' : 'csv';
  const baseName = row.name.replace(/[^a-zA-Z0-9._-]+/g, '_');

  if (format === 'xlsx') {
    try {
      const buffer = await buildStyledXlsxBufferFromCsv(row.csv_content, row.name || 'SouronEye Leads');
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      res.setHeader('Content-Disposition', `attachment; filename="${baseName}.xlsx"`);
      res.send(buffer);
      return;
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Failed to build Excel workbook' });
      return;
    }
  }

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${baseName}.csv"`);
  res.send(row.csv_content);
});

exportsRouter.delete('/exports/:id', async (req: AuthedRequest, res) => {
  const exportId = String(req.params.id || '').trim();
  const supabase = getServiceSupabase();

  const { data: row } = await supabase
    .from('client_exports')
    .select('client_id')
    .eq('id', exportId)
    .maybeSingle();

  if (!row) {
    res.status(404).json({ error: 'Export not found' });
    return;
  }
  if (
    req.authUser?.role !== 'super_admin' &&
    (!req.authUser?.clientId || !row.client_id || row.client_id !== req.authUser.clientId)
  ) {
    res.status(403).json({ error: 'Forbidden' });
    return;
  }

  const { error } = await supabase.from('client_exports').delete().eq('id', exportId);
  if (error) {
    res.status(500).json({ error: error.message });
    return;
  }
  res.json({ success: true });
});
