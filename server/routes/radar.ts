import { Router } from 'express';
import { z } from 'zod';
import { requireSuperAdmin } from '../auth.ts';
import { getServiceSupabase } from '../db.ts';
import { fetchViaResidentialProxy, CHROME_UA } from '../services/residentialProxy.ts';
import { parseBatchJobsHtml } from '../../shared/jobHtmlParser.ts';
import {
  executeDailyRadarScan,
  getScheduleConfig,
  recoverStuckRadarSweep,
  saveScheduleConfig
} from '../services/radarEngine.ts';

export const radarRouter = Router();

const SchedulePatchSchema = z
  .object({
    enabled: z.boolean().optional(),
    intervalHours: z.number().min(1).max(168).optional()
  })
  .strict();

radarRouter.get('/daily-radar/schedule', requireSuperAdmin, async (_req, res) => {
  const cfg = await getScheduleConfig();
  res.json(cfg);
});

radarRouter.post('/daily-radar/schedule', requireSuperAdmin, async (req, res) => {
  const parsed = SchedulePatchSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid schedule config' });
    return;
  }
  const updated = await saveScheduleConfig(parsed.data);
  res.json(updated);
});

radarRouter.post('/daily-radar/run-now', requireSuperAdmin, async (req, res) => {
  const concurrency = req.body?.concurrency ? Number(req.body.concurrency) : 15;
  const maxCompaniesPerRun = req.body?.maxCompaniesPerRun ? Number(req.body.maxCompaniesPerRun) : undefined;

  executeDailyRadarScan('manual_super_admin', { concurrency, maxCompaniesPerRun }).catch((err) => {
    console.error('[RadarRoute] Background manual sweep error:', err);
  });

  res.json({ started: true, success: true, message: 'Daily Radar sweep initiated on server' });
});

radarRouter.post('/daily-radar/recover', requireSuperAdmin, async (_req, res) => {
  const result = await recoverStuckRadarSweep(true);
  res.json({ success: true, ...result });
});

radarRouter.get('/daily-radar/runs', requireSuperAdmin, async (_req, res) => {
  const supabase = getServiceSupabase();
  const { data } = await supabase
    .from('radar_sweep_runs')
    .select('*')
    .order('started_at', { ascending: false })
    .limit(15);
  res.json({ runs: data || [] });
});

radarRouter.post('/scan-company', requireSuperAdmin, async (req, res) => {
  const companyId = String(req.body?.companyId || '').trim();
  if (!companyId) {
    res.status(400).json({ error: 'Missing companyId' });
    return;
  }
  try {
    const targetUrl = `https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search?f_C=${encodeURIComponent(
      companyId
    )}&geoId=92000000&sortBy=DD&start=0`;
    const result = await fetchViaResidentialProxy(targetUrl, { 'User-Agent': CHROME_UA });
    const jobs = parseBatchJobsHtml(result.body);
    res.json({ success: true, count: jobs.length, jobs });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Failed to scan company' });
  }
});
