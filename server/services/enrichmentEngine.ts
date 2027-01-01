import { getServiceSupabase } from '../db.ts';
import { fetchViaResidentialProxy, nextBotUserAgent, CHROME_UA, type ProxyFetchResponse } from './residentialProxy.ts';
import {
  normalizeLinkedInCompanyUrl,
  parseBatchJobsHtml,
  parseCompanyHtml,
  parseJobDetailHtml as parseLinkedInJobDetailHtml
} from '../../shared/jobHtmlParser.ts';
import { calculateAccuratePostedDate } from '../../shared/dateUtils.ts';
import { classifyJobWithDecisions } from './openaiDecisions.ts';
import { scanCompanyRosterServer } from './leadOcean.ts';

async function fetchWithProxyRetry(
  url: string,
  headers: Record<string, string>,
  maxAttempts = 3,
  options: { retryEmptyStub?: boolean } = {}
): Promise<ProxyFetchResponse> {
  let lastRes: ProxyFetchResponse = { status: 0, body: '', headers: {} };
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    // Rotate residential IP on retries by bypassing keep-alive socket pooling
    const forceFresh = attempt > 1;
    try {
      const res = await fetchViaResidentialProxy(url, headers, undefined, 5, forceFresh, { retries: 1 });
      lastRes = res;
      if (res.status === 404) return res;
      if (res.status >= 200 && res.status < 400) {
        const body = res.body || '';
        // Valid LinkedIn pages often embed "uas/login" or "authwall" inside "Sign in to apply" links;
        // never discard a 200 page that already contains real job, search-card, or company markup.
        const hasRealContent =
          /show-more-less-html__markup|description__text|base-search-card|top-card-layout__title|org-top-card|no longer accepting applications/i.test(
            body
          );
        const isChallenge =
          !hasRealContent &&
          /authwall|uas\/login|checkpoint\/challenge|captcha-internal|verify you are a human|session_redirect/i.test(
            body
          );
        const isTinyStub = options.retryEmptyStub && !body.includes('base-search-card') && isChallenge;
        if (!isChallenge && !isTinyStub) return res;
      }
    } catch {
      // Transient proxy/socket blip -> retry on fresh rotating IP
    }
    if (attempt < maxAttempts) {
      await new Promise((r) => setTimeout(r, 700 * attempt + Math.floor(Math.random() * 500)));
    }
  }
  return lastRes;
}

function isSoft404Html(html: string): boolean {
  if (!html) return false;
  return (
    html.includes('404 - Page not found') ||
    html.includes('Page not found') ||
    html.includes('Profile Not Found') ||
    html.includes("This page doesn't exist")
  );
}

function isClosedJobHtml(html: string): boolean {
  if (!html) return false;
  return (
    /no longer accepting applications/i.test(html) ||
    /this job is no longer available/i.test(html) ||
    /job posting has expired/i.test(html) ||
    /class="[^"]*closed-job[^"]*"/i.test(html)
  );
}

async function markJobClosed(supabase: ReturnType<typeof getServiceSupabase>, jobId: string): Promise<void> {
  await supabase
    .from('master_jobs')
    .update({
      status: 'CLOSED',
      closed_at: new Date().toISOString()
    })
    .eq('id', jobId);
}

/**
 * Hydrates a job with full LinkedIn description, criteria, applicants, and poster,
 * falling back to /jobs/view/ if the guest API returns non-200/empty, marking 404/closed
 * jobs as CLOSED, and running OpenAI Decisions (gpt-6-luna) classification ONLY when
 * a non-empty description is available.
 */
export async function hydrateAndClassifyJobOnServer(job: {
  id: string;
  linkedin_job_id: string;
  title: string;
  company_name?: string | null;
  location?: string | null;
  description?: string | null;
}): Promise<boolean> {
  const supabase = getServiceSupabase();
  try {
    const updatePayload: Record<string, any> = {};
    let detailTitle = job.title;
    let detailCompany = job.company_name || undefined;
    let detailLocation = job.location || undefined;
    let detailDescription = (job.description || '').trim();

    if (!detailDescription) {
      // Plan A: lightweight guest jobPosting endpoint (~8 KB gzipped).
      // Retry directly on 429/transient errors instead of spilling into the 3.8x heavier /jobs/view/ page.
      const detailUrl = `https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/${job.linkedin_job_id}`;
      const guestRes = await fetchWithProxyRetry(detailUrl, { 'User-Agent': CHROME_UA }, 5);

      if (guestRes.status === 200 && isClosedJobHtml(guestRes.body)) {
        await markJobClosed(supabase, job.id);
        return false;
      }

      let detail =
        guestRes.status === 200 && guestRes.body
          ? parseLinkedInJobDetailHtml(guestRes.body, {
              title: job.title,
              company_name: job.company_name || undefined,
              location: job.location || undefined
            })
          : null;

      // Plan B (/jobs/view/, ~30 KB) ONLY when Plan A returned a real 200 with missing description or a 404 to confirm.
      const shouldFallbackToView =
        (guestRes.status === 200 && (!guestRes.body?.trim() || !detail?.description?.trim())) ||
        guestRes.status === 404;

      if (shouldFallbackToView) {
        const viewUrl = `https://www.linkedin.com/jobs/view/${job.linkedin_job_id}`;
        const viewRes = await fetchViaResidentialProxy(
          viewUrl,
          { 'User-Agent': CHROME_UA },
          undefined,
          5,
          false,
          { retries: 1 }
        );

        if (viewRes.status === 404 || isClosedJobHtml(viewRes.body) || isSoft404Html(viewRes.body)) {
          await markJobClosed(supabase, job.id);
          return false;
        }

        if (viewRes.status === 200 && viewRes.body) {
          if (isClosedJobHtml(viewRes.body)) {
            await markJobClosed(supabase, job.id);
            return false;
          }
          detail = parseLinkedInJobDetailHtml(viewRes.body, {
            title: job.title,
            company_name: job.company_name || undefined,
            location: job.location || undefined
          });
        } else if (guestRes.status === 404) {
          await markJobClosed(supabase, job.id);
          return false;
        }
      }

      if (detail) {
        detailTitle = detail.title || job.title;
        detailCompany = detail.company_name || detailCompany;
        detailLocation = detail.location || detailLocation;
        detailDescription = (detail.description || '').trim();

        if (detailDescription) updatePayload.description = detailDescription;
        if (detail.applicants) updatePayload.applicants = detail.applicants;
        if (detail.criteria && Object.keys(detail.criteria).length > 0) updatePayload.criteria = detail.criteria;
        if (detail.job_poster) updatePayload.job_poster = detail.job_poster;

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
      }
    }

    // NEVER stamp jev_classified_at when scraping failed and description is still null/empty
    if (!detailDescription) {
      if (Object.keys(updatePayload).length > 0) {
        await supabase.from('master_jobs').update(updatePayload).eq('id', job.id);
      }
      return false;
    }

    const cls = await classifyJobWithDecisions({
      title: detailTitle,
      company_name: detailCompany,
      location: detailLocation,
      description: detailDescription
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

    if (Object.keys(updatePayload).length > 0) {
      await supabase.from('master_jobs').update(updatePayload).eq('id', job.id);
    }
    return Boolean(cls);
  } catch (err: any) {
    console.warn(`[EnrichmentEngine] Job hydration failed (${job.linkedin_job_id}):`, err?.message);
    return false;
  }
}

async function resolveCompanyLinkedinViaBing(name: string, domain?: string | null): Promise<string | null> {
  const q = domain ? `site:linkedin.com/company "${domain}" OR "${name}"` : `site:linkedin.com/company "${name}"`;
  try {
    const res = await fetchWithProxyRetry(`https://www.bing.com/search?q=${encodeURIComponent(q)}&setlang=en`, {
      'User-Agent': CHROME_UA
    }, 2);
    const m = res.body.match(/https:\/\/(?:www\.)?linkedin\.com\/company\/[a-zA-Z0-9\-_%]+/i);
    return m ? normalizeLinkedInCompanyUrl(m[0]) : null;
  } catch {
    return null;
  }
}

async function mapWithConcurrency<T>(
  items: T[],
  concurrency: number,
  fn: (item: T) => Promise<void>
): Promise<void> {
  let idx = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (idx < items.length) {
      const current = items[idx++];
      if (current) await fn(current);
    }
  });
  await Promise.all(workers);
}

/**
 * Enriches a single company's LinkedIn numeric ID & metadata (with V1 auto-retry & 404 blacklisting),
 * runs baseline job scan across all buckets, hydrates & classifies ALL discovered jobs immediately,
 * AND automatically fetches LeadOcean employee roster whenever open jobs are found.
 */
export async function enrichCompanyServer(
  companyId: string,
  options: { skipInlineStage2?: boolean } = {}
): Promise<{ success: boolean; jobsFound: number; error?: string; blacklisted?: boolean }> {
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
    const metaPatch: Record<string, any> = {};

    if (!numericId || !comp.logo_url || !comp.linkedin_headcount) {
      const profileRes = await fetchWithProxyRetry(liUrl, { 'User-Agent': nextBotUserAgent() }, 2);

      if (profileRes.status === 404 || isSoft404Html(profileRes.body)) {
        const errMsg = 'Non-existent or deleted profile (404)';
        await supabase
          .from('master_companies')
          .update({ status: 'blacklisted', error_message: errMsg, updated_at: new Date().toISOString() })
          .eq('id', comp.id);
        return { success: false, jobsFound: 0, error: errMsg, blacklisted: true };
      }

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
      } else if (!numericId) {
        const errMsg = `LinkedIn profile HTTP ${profileRes.status}`;
        await supabase
          .from('master_companies')
          .update({ status: 'failed', error_message: errMsg, updated_at: new Date().toISOString() })
          .eq('id', comp.id);
        return { success: false, jobsFound: 0, error: errMsg, blacklisted: true };
      }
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
          error_message: 'Could not extract numeric LinkedIn Company ID',
          updated_at: new Date().toISOString()
        })
        .eq('id', comp.id);
      return { success: false, jobsFound: 0, error: 'Could not extract numeric LinkedIn Company ID' };
    }

    // Baseline full open job scan (Worldwide geoId=92000000, no date filter, up to LinkedIn's ~1,000-result ceiling)
    const MAX_BASELINE_PAGES = 100;
    const parsedJobs: ReturnType<typeof parseBatchJobsHtml> = [];
    const seenJobIds = new Set<string>();
    let baselineError: string | null = null;
    for (let page = 0; page < MAX_BASELINE_PAGES; page++) {
      const jobsUrl = `https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search?f_C=${numericId}&geoId=92000000&sortBy=DD&start=${page * 10}`;
      const jobsRes = await fetchWithProxyRetry(
        jobsUrl,
        { 'User-Agent': CHROME_UA },
        4,
        { retryEmptyStub: true }
      );
      if (jobsRes.status !== 200 || !jobsRes.body) {
        baselineError = jobsRes.status !== 200 ? `HTTP ${jobsRes.status}` : 'Empty response body';
        break;
      }
      const items = parseBatchJobsHtml(jobsRes.body);
      if (items.length === 0) break;
      let newOnPage = 0;
      for (const item of items) {
        if (!seenJobIds.has(item.jobId)) {
          seenJobIds.add(item.jobId);
          parsedJobs.push(item);
          newOnPage++;
        }
      }
      // Guard against LinkedIn repeating already-seen pages near pagination limits
      if (newOnPage === 0) break;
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
        .upsert(rows, { onConflict: 'linkedin_job_id', ignoreDuplicates: true })
        .select('id, linkedin_job_id, title, company_name, location, description, jev_classified_at');

      if (!options.skipInlineStage2) {
        // Hydrate & AI-classify immediately for single-company manual enrich clicks
        const toHydrate = (insertedJobs || []).filter((j) => !j.description || !j.jev_classified_at);
        await mapWithConcurrency(toHydrate, 5, async (j) => {
          await hydrateAndClassifyJobOnServer(j);
        });

        // Automatic Employee Roster Fetch: as soon as open jobs are found, pull LeadOcean roster
        if (!comp.contacts_scanned_at) {
          await scanCompanyRosterServer(comp.id, { clientId: null }).catch((e: any) =>
            console.warn(`[EnrichmentEngine] Auto-roster failed for ${comp.name}:`, e?.message)
          );
        }
      }
      // When skipInlineStage2=true (background worker), Stage 2 loops hydrate descriptions,
      // classify with JEV, and fetch LeadOcean rosters asynchronously without stalling worker slots.
    }

    const updateFields: Record<string, any> = {
      ...metaPatch,
      linkedin_url: liUrl,
      linkedin_company_id: numericId,
      status: 'active_pool',
      error_message: baselineError ? `baseline_scan_incomplete: ${baselineError}` : null,
      updated_at: new Date().toISOString()
    };
    if (!baselineError) {
      updateFields.last_scanned_at = new Date().toISOString();
    }

    await supabase.from('master_companies').update(updateFields).eq('id', comp.id);

    if (baselineError) {
      // Queue a durable full open-jobs retry (~15m later) without re-downloading the 41 KB company page
      await supabase.from('background_jobs').insert({
        job_type: 'radar_sweep_batch',
        status: 'queued',
        priority: 6,
        max_attempts: 3,
        run_after: new Date(Date.now() + 15 * 60_000).toISOString(),
        payload: {
          companies: [
            {
              id: comp.id,
              name: metaPatch.name || comp.name,
              linkedin_url: liUrl,
              linkedin_company_id: numericId
            }
          ],
          lookbackSec: 0,
          source: 'baseline_retry'
        }
      });
    }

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
