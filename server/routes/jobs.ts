import { Router, type Response } from 'express';
import { getServiceSupabase } from '../db.ts';
import { requireSuperAdmin, type AuthedRequest } from '../auth.ts';
import { fetchViaResidentialProxy, nextBotUserAgent, CHROME_UA, isAllowedProxyHost } from '../services/residentialProxy.ts';
import { hydrateAndClassifyJobOnServer } from '../services/enrichmentEngine.ts';
import { classifyJobByIdOnServer } from '../services/openaiDecisions.ts';

export const jobsRouter = Router();

interface AuthorizedJobRow {
  id: string;
  company_id: string;
  linkedin_job_id: string;
  title: string;
  company_name: string | null;
  location: string | null;
  description: string | null;
  ai_target_contacts: any;
  jev_raw: any;
}

/**
 * Verifies the job exists and, for non-super_admin callers, verifies their
 * workspace (clientId) has the job's company in `client_tams` before executing
 * paid scrape or AI actions.
 */
async function assertTenantJobAccess(
  req: AuthedRequest,
  res: Response,
  jobId: string
): Promise<AuthorizedJobRow | null> {
  if (!jobId) {
    res.status(400).json({ error: 'Job ID required' });
    return null;
  }

  const supabase = getServiceSupabase();
  const { data: job, error } = await supabase
    .from('master_jobs')
    .select('id, company_id, linkedin_job_id, title, company_name, location, description, ai_target_contacts, jev_raw')
    .eq('id', jobId)
    .maybeSingle();

  if (error) {
    res.status(500).json({ error: error.message });
    return null;
  }
  if (!job) {
    res.status(404).json({ error: 'Job not found' });
    return null;
  }

  if (req.authUser?.role === 'super_admin') {
    return job as AuthorizedJobRow;
  }

  const clientId = req.authUser?.clientId;
  if (!clientId) {
    res.status(403).json({ error: 'Workspace access required for this action' });
    return null;
  }

  const { data: tamLink, error: tamErr } = await supabase
    .from('client_tams')
    .select('company_id')
    .eq('client_id', clientId)
    .eq('company_id', job.company_id)
    .maybeSingle();

  if (tamErr) {
    res.status(500).json({ error: tamErr.message });
    return null;
  }
  if (!tamLink) {
    res.status(403).json({ error: 'Access denied: job company is not in your workspace TAM' });
    return null;
  }

  return job as AuthorizedJobRow;
}

jobsRouter.post('/jobs/:id/hydrate', async (req: AuthedRequest, res) => {
  const jobId = String(req.params.id || '').trim();
  const job = await assertTenantJobAccess(req, res, jobId);
  if (!job) return;

  const ok = await hydrateAndClassifyJobOnServer(job);
  const supabase = getServiceSupabase();
  const { data: updated } = await supabase.from('master_jobs').select('*').eq('id', jobId).maybeSingle();
  res.json({ success: ok, job: updated });
});

jobsRouter.post('/jobs/:id/classify', async (req: AuthedRequest, res) => {
  const jobId = String(req.params.id || '').trim();
  const job = await assertTenantJobAccess(req, res, jobId);
  if (!job) return;

  const ok = await classifyJobByIdOnServer(jobId);
  res.json({ success: ok });
});

jobsRouter.get('/jobs/:id/target-contacts', async (req: AuthedRequest, res) => {
  const jobId = String(req.params.id || '').trim();
  const job = await assertTenantJobAccess(req, res, jobId);
  if (!job) return;

  const cached = job.ai_target_contacts || job.jev_raw?.ai_target_contacts || null;
  res.json({ success: true, cached: Boolean(cached), ai_target_contacts: cached });
});

jobsRouter.post('/jobs/:id/target-contacts', async (req: AuthedRequest, res) => {
  const jobId = String(req.params.id || '').trim();
  const job = await assertTenantJobAccess(req, res, jobId);
  if (!job) return;

  const aiTargetContacts = req.body?.ai_target_contacts ?? req.body?.targetContacts;
  const classification = req.body?.classification;
  const forceRefresh = Boolean(req.body?.forceRefresh);
  const existingCached = job.ai_target_contacts || job.jev_raw?.ai_target_contacts || null;

  if (!aiTargetContacts) {
    if (existingCached && !forceRefresh) {
      res.json({ success: true, cached: true, ai_target_contacts: existingCached });
      return;
    }
    res.status(400).json({ error: 'Missing ai_target_contacts' });
    return;
  }

  if (existingCached && !forceRefresh && req.body?.returnCachedIfPresent) {
    res.json({ success: true, cached: true, ai_target_contacts: existingCached });
    return;
  }

  const supabase = getServiceSupabase();
  const updatePayload: Record<string, any> = {
    ai_target_contacts: aiTargetContacts
  };
  if (classification && typeof classification === 'object') {
    const hasFields = Boolean(
      classification.department ||
        classification.seniority_level ||
        classification.workplace_type ||
        classification.employment_type ||
        classification.country_region ||
        classification.job_function ||
        classification.industries ||
        classification.min_years_experience !== undefined
    );
    if (hasFields && job.description && job.description.trim().length > 0) {
      updatePayload.jev_classified_at = new Date().toISOString();
    }
    if (classification.department) updatePayload.department = classification.department;
    if (classification.seniority_level) updatePayload.seniority_level = classification.seniority_level;
    if (classification.workplace_type) updatePayload.workplace_type = classification.workplace_type;
    if (classification.employment_type) updatePayload.employment_type = classification.employment_type;
    if (classification.country_region) updatePayload.country_region = classification.country_region;
    if (classification.job_function) updatePayload.job_function = classification.job_function;
    if (classification.industries) updatePayload.industries = classification.industries;
    if (classification.min_years_experience !== undefined) {
      updatePayload.min_years_experience = classification.min_years_experience;
    }
  }

  const { error } = await supabase.from('master_jobs').update(updatePayload).eq('id', jobId);
  if (error) {
    res.status(500).json({ error: error.message });
    return;
  }
  res.json({ success: true, cached: false, ai_target_contacts: aiTargetContacts });
});

jobsRouter.get('/linkedin-cache', requireSuperAdmin, async (req, res) => {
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

jobsRouter.get('/search-fallback', requireSuperAdmin, async (req, res) => {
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
