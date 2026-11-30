import { getServiceSupabase } from '../db.ts';
import { fetchViaResidentialProxy, nextBotUserAgent, CHROME_UA } from './residentialProxy.ts';
import {
  normalizeLinkedInCompanyUrl,
  parseBatchJobsHtml,
  parseCompanyHtml,
  parseJobDetailHtml
} from '../../shared/jobHtmlParser.ts';
import { calculateAccuratePostedDate } from '../../shared/dateUtils.ts';
import { classifyJobWithDecisions } from './openaiDecisions.ts';

export async function hydrateAndClassifyJobOnServer(job: {
  id: string;
  linkedin_job_id: string;
  title: string;
  company_name?: string | null;
  location?: string | null;
}): Promise<boolean> {
  const supabase = getServiceSupabase();
  try {
    const detailUrl = `https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/${job.linkedin_job_id}`;
    const res = await fetchViaResidentialProxy(detailUrl, { 'User-Agent': CHROME_UA });
    if (res.status !== 200 || !res.body) return false;

    const detail = parseJobDetailHtml(res.body, {
      title: job.title,
      company_name: job.company_name || undefined,
      location: job.location || undefined
    });

    const updatePayload: Record<string, any> = {
      description: detail.description || null,
      applicants: detail.applicants || null,
      criteria: detail.criteria || null,
      job_poster: detail.job_poster || null
    };

    if (detail.criteria?.['Seniority level'] && detail.criteria['Seniority level'] !== 'Not Applicable') {
      updatePayload.seniority_level = detail.criteria['Seniority level'];
    }
    if (detail.criteria?.['Employment type']) {
      updatePayload.employment_type = detail.criteria['Employment type'];
    }
    if (detail.criteria?.['Job function']) {
      updatePayload.job_function = detail.criteria['Job function'];
    }
    if (detail.criteria?.['Industries']) {
      updatePayload.industries = detail.criteria['Industries'];
    }

    if (detail.description && detail.description.length > 50) {
      const cls = await classifyJobWithDecisions({
        title: detail.title || job.title,
        company_name: detail.company_name || job.company_name,
        location: detail.location || job.location,
        description: detail.description
      });
      if (cls) {
        updatePayload.jev_classified_at = new Date().toISOString();
        updatePayload.jev_raw = cls.raw;
        updatePayload.min_years_experience = cls.min_years_experience;
        if (cls.seniority_level) updatePayload.seniority_level = cls.seniority_level;
        if (cls.employment_type) updatePayload.employment_type = cls.employment_type;
        if (cls.workplace_type) updatePayload.workplace_type = cls.workplace_type;
        if (cls.department) updatePayload.department = cls.department;
        if (cls.country_region) updatePayload.country_region = cls.country_region;
      }
    }

    await supabase.from('master_jobs').update(updatePayload).eq('id', job.id);
    return true;
  } catch (err: any) {
    console.warn(`[EnrichmentEngine] Job hydration failed (${job.linkedin_job_id}):`, err?.message);
    return false;
  }
}

async function resolveCompanyLinkedinViaBing(name: string, domain?: string | null): Promise<string | null> {
  const q = domain ? `site:linkedin.com/company "${domain}" OR "${name}"` : `site:linkedin.com/company "${name}"`;
  try {
    const res = await fetchViaResidentialProxy(`https://www.bing.com/search?q=${encodeURIComponent(q)}&setlang=en`, {
      'User-Agent': CHROME_UA
    });
    const m = res.body.match(/https:\/\/(?:www\.)?linkedin\.com\/company\/[a-zA-Z0-9\-_%]+/i);
    return m ? normalizeLinkedInCompanyUrl(m[0]) : null;
  } catch {
    return null;
  }
}

/**
 * Enriches a single company's LinkedIn numeric ID & metadata, runs baseline job scan
 * (all open roles: <24h, 1w, 30d, >30d), hydrates & classifies them, and marks active_pool.
 */
export async function enrichCompanyServer(
  companyId: string
): Promise<{ success: boolean; jobsFound: number; error?: string }> {
  const supabase = getServiceSupabase();
  const { data: comp, error } = await supabase
    .from('master_companies')
    .select('*')
    .eq('id', companyId)
    .maybeSingle();

  if (error || !comp) {
    return { success: false, jobsFound: 0, error: 'Company not found' };
  }

  await supabase
    .from('master_companies')
    .update({ status: 'enriching', error_message: null, updated_at: new Date().toISOString() })
    .eq('id', comp.id);

  try {
    let liUrl = normalizeLinkedInCompanyUrl(comp.linkedin_url);
    if (!liUrl || comp.linkedin_url.includes('pending-') || comp.linkedin_url.includes('unknown-')) {
      const discovered = await resolveCompanyLinkedinViaBing(comp.name, comp.domain);
      if (discovered) liUrl = discovered;
    }

    if (!liUrl) {
      await supabase
        .from('master_companies')
        .update({ status: 'failed', error_message: 'Missing valid LinkedIn company URL', updated_at: new Date().toISOString() })
        .eq('id', comp.id);
      return { success: false, jobsFound: 0, error: 'Missing valid LinkedIn company URL' };
    }

    let numericId = comp.linkedin_company_id && comp.linkedin_company_id.length >= 4 ? comp.linkedin_company_id : '';
    let metaPatch: Record<string, any> = {};

    const profileRes = await fetchViaResidentialProxy(liUrl, { 'User-Agent': nextBotUserAgent() });
    if (profileRes.status === 200 && profileRes.body) {
      const parsedMeta = parseCompanyHtml(profileRes.body, liUrl);
      if (parsedMeta.linkedin_company_id) numericId = parsedMeta.linkedin_company_id;
      if (parsedMeta.name && (!comp.name || comp.name === 'Unnamed Company')) metaPatch.name = parsedMeta.name;
      if (parsedMeta.logo_url) metaPatch.logo_url = parsedMeta.logo_url;
      if (parsedMeta.industry) metaPatch.industry = parsedMeta.industry;
      if (parsedMeta.headquarters) metaPatch.headquarters = parsedMeta.headquarters;
      if (parsedMeta.description) metaPatch.description = parsedMeta.description;
      if (parsedMeta.linkedin_headcount) metaPatch.linkedin_headcount = parsedMeta.linkedin_headcount;
      if (parsedMeta.employee_range && !comp.employee_range) metaPatch.employee_range = parsedMeta.employee_range;
    }

    if (!numericId) {
      const urlNumeric = liUrl.match(/\/company\/(\d+)/i);
      if (urlNumeric) numericId = urlNumeric[1];
    }

    if (!numericId) {
      await supabase
        .from('master_companies')
        .update({
          ...metaPatch,
          linkedin_url: liUrl,
          status: 'failed',
          error_message: `Could not extract LinkedIn numeric Company ID (HTTP ${profileRes.status})`,
          updated_at: new Date().toISOString()
        })
        .eq('id', comp.id);
      return { success: false, jobsFound: 0, error: 'LinkedIn numeric ID not found' };
    }

    // Baseline full open job scan (first 3 pages = up to 30 active jobs across all buckets)
    const parsedJobs: ReturnType<typeof parseBatchJobsHtml> = [];
    const seenJobIds = new Set<string>();
    for (let page = 0; page < 3; page++) {
      const jobsUrl = `https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search?f_C=${numericId}&sortBy=DD&start=${page * 10}`;
      const jobsRes = await fetchViaResidentialProxy(jobsUrl, { 'User-Agent': CHROME_UA });
      if (jobsRes.status !== 200 || !jobsRes.body) break;
      const items = parseBatchJobsHtml(jobsRes.body);
      if (items.length === 0) break;
      for (const item of items) {
        if (!seenJobIds.has(item.jobId)) {
          seenJobIds.add(item.jobId);
          parsedJobs.push(item);
        }
      }
      if (items.length < 10) break;
    }

    if (parsedJobs.length > 0) {
      const rows = parsedJobs.map((j) => ({
        company_id: comp.id,
        linkedin_job_id: j.jobId,
        title: j.title,
        company_name: metaPatch.name || comp.name,
        location: j.location || 'Remote / Global',
        posted_date: calculateAccuratePostedDate(j.postedDate, j.postedDateRelative, false),
        posted_date_relative: j.postedDateRelative || 'Recently',
        job_url: j.jobUrl || `https://www.linkedin.com/jobs/view/${j.jobId}`,
        status: 'ACTIVE'
      }));

      const { data: insertedJobs } = await supabase
        .from('master_jobs')
        .upsert(rows, { onConflict: 'linkedin_job_id' })
        .select('id, linkedin_job_id, title, company_name, location, description');

      // Hydrate & classify up to 10 baseline jobs synchronously; queue any remainder
      const toHydrate = (insertedJobs || []).filter((j) => !j.description);
      for (const j of toHydrate.slice(0, 10)) {
        await hydrateAndClassifyJobOnServer(j);
      }
      if (toHydrate.length > 10) {
        await supabase.from('background_jobs').insert(
          toHydrate.slice(10).map((j) => ({
            job_type: 'job_hydrate_classify',
            payload: { jobId: j.id },
            status: 'queued',
            priority: 6
          }))
        );
      }
    }

    await supabase
      .from('master_companies')
      .update({
        ...metaPatch,
        linkedin_url: liUrl,
        linkedin_company_id: numericId,
        status: 'active_pool',
        error_message: null,
        last_scanned_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
      })
      .eq('id', comp.id);

    return { success: true, jobsFound: parsedJobs.length };
  } catch (err: any) {
    await supabase
      .from('master_companies')
      .update({
        status: 'failed',
        error_message: err?.message || 'Enrichment error',
        updated_at: new Date().toISOString()
      })
      .eq('id', comp.id);
    return { success: false, jobsFound: 0, error: err?.message };
  }
}
