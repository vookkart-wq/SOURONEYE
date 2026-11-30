import { Router } from 'express';
import { getServiceSupabase } from '../db.ts';
import { fetchViaResidentialProxy, nextBotUserAgent, CHROME_UA, isAllowedProxyHost } from '../services/residentialProxy.ts';
import { hydrateAndClassifyJobOnServer } from '../services/enrichmentEngine.ts';
import { classifyJobByIdOnServer } from '../services/openaiDecisions.ts';

export const jobsRouter = Router();

jobsRouter.post('/jobs/:id/hydrate', async (req, res) => {
  const jobId = String(req.params.id || '').trim();
  const supabase = getServiceSupabase();
  const { data: job } = await supabase
    .from('master_jobs')
    .select('id, linkedin_job_id, title, company_name, location, description')
    .eq('id', jobId)
    .maybeSingle();

  if (!job) {
    res.status(404).json({ error: 'Job not found' });
    return;
  }

  const ok = await hydrateAndClassifyJobOnServer(job);
  const { data: updated } = await supabase.from('master_jobs').select('*').eq('id', jobId).maybeSingle();
  res.json({ success: ok, job: updated });
});

jobsRouter.post('/jobs/:id/classify', async (req, res) => {
  const jobId = String(req.params.id || '').trim();
  const ok = await classifyJobByIdOnServer(jobId);
  res.json({ success: ok });
});

jobsRouter.post('/jobs/:id/target-contacts', async (req, res) => {
  const jobId = String(req.params.id || '').trim();
  const { ai_target_contacts, classification } = req.body || {};
  if (!ai_target_contacts) {
    res.status(400).json({ error: 'Missing ai_target_contacts' });
    return;
  }

  const supabase = getServiceSupabase();
  const updatePayload: Record<string, any> = { ai_target_contacts };
  if (classification) {
    updatePayload.jev_classified_at = new Date().toISOString();
    if (classification.department) updatePayload.department = classification.department;
    if (classification.seniority_level) updatePayload.seniority_level = classification.seniority_level;
    if (classification.workplace_type) updatePayload.workplace_type = classification.workplace_type;
    if (classification.employment_type) updatePayload.employment_type = classification.employment_type;
    if (classification.country_region) updatePayload.country_region = classification.country_region;
    if (classification.min_years_experience !== undefined) {
      updatePayload.min_years_experience = classification.min_years_experience;
    }
  }

  const { error } = await supabase.from('master_jobs').update(updatePayload).eq('id', jobId);
  if (error) {
    res.status(500).json({ error: error.message });
    return;
  }
  res.json({ success: true });
});

jobsRouter.get('/linkedin-cache', async (req, res) => {
  const targetUrl = String(req.query.url || '').trim();
  if (!targetUrl) {
    res.status(400).json({ error: 'Missing url parameter' });
    return;
  }
  try {
    const parsed = new URL(targetUrl.startsWith('http') ? targetUrl : `https://${targetUrl}`);
    if (!isAllowedProxyHost(parsed.hostname)) {
      res.status(403).json({ error: 'Target host is not allowed' });
      return;
    }
    const isCompany = parsed.pathname.includes('/company/');
    const result = await fetchViaResidentialProxy(parsed.toString(), {
      'User-Agent': isCompany ? nextBotUserAgent() : CHROME_UA
    });
    res.status(result.status).setHeader('Content-Type', 'text/html; charset=utf-8').send(result.body);
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Proxy fetch failed' });
  }
});

jobsRouter.get('/search-fallback', async (req, res) => {
  const query = String(req.query.q || '').trim();
  if (!query) {
    res.status(400).json({ error: 'Missing q parameter' });
    return;
  }
  try {
    const targetUrl = `https://www.bing.com/search?q=${encodeURIComponent(query)}&setlang=en`;
    const result = await fetchViaResidentialProxy(targetUrl, { 'User-Agent': CHROME_UA });
    const bResults = [...result.body.matchAll(/<li class="b_algo"[\s\S]*?<\/li>/gi)];
    const snippets: Array<{ title: string; snippet: string; url: string }> = [];
    for (const item of bResults) {
      const block = item[0];
      const h2 = block.match(/<h2><a[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a><\/h2>/i);
      const p = block.match(/<p[^>]*>([\s\S]*?)<\/p>/i);
      const url = h2 ? h2[1] : '';
      const title = h2 ? h2[2].replace(/<[^>]+>/g, '').trim() : '';
      const snippet = p ? p[1].replace(/<[^>]+>/g, '').trim() : '';
      if (title || snippet) snippets.push({ title, snippet, url });
    }
    res.json({ success: true, count: snippets.length, results: snippets });
  } catch (err: any) {
    res.json({ success: false, error: err?.message, results: [] });
  }
});
