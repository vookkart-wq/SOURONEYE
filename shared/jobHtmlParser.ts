import type { JobPoster } from './types';

export interface ParsedSearchJob {
  jobId: string;
  title: string;
  companyName: string;
  companyUrl: string;
  location: string;
  postedDate: string;
  postedDateRelative: string;
  jobUrl: string;
}

export interface ParsedCompanyMeta {
  linkedin_company_id: string;
  name: string;
  logo_url: string;
  industry: string;
  headquarters: string;
  description: string;
  linkedin_headcount?: number;
  employee_range?: string;
}

export interface ParsedJobDetail {
  title: string;
  company_name: string;
  location: string;
  posted_date_relative: string;
  applicants?: string;
  criteria: Record<string, string>;
  job_poster?: JobPoster;
  description: string;
  description_html: string;
}

export function normalizeLinkedInCompanyUrl(input: string): string {
  let clean = (input || '').trim();
  if (!clean) return '';

  if (clean.includes('https://') && clean.indexOf('https://') !== clean.lastIndexOf('https://')) {
    const secondHttp = clean.indexOf('https://', 8);
    if (secondHttp > 0) clean = clean.substring(0, secondHttp).trim();
  } else if (clean.includes('http://') && clean.indexOf('http://') !== clean.lastIndexOf('http://')) {
    const secondHttp = clean.indexOf('http://', 7);
    if (secondHttp > 0) clean = clean.substring(0, secondHttp).trim();
  }

  if (!clean.startsWith('http://') && !clean.startsWith('https://')) {
    clean = `https://${clean}`;
  }

  clean = clean.replace(/^(https?:\/\/)?(linkedin\.com)/i, '$1www.linkedin.com');

  try {
    const parsed = new URL(clean);
    if (!parsed.hostname.includes('linkedin.com')) return '';
    return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
  } catch {
    return clean.split('?')[0].replace(/\/+$/, '');
  }
}

export function parseBatchJobsHtml(html: string): ParsedSearchJob[] {
  const liMatches = [...html.matchAll(/<li[\s\S]*?<\/li>/gi)].map((m) => m[0]);
  const jobs: ParsedSearchJob[] = [];

  for (const li of liMatches) {
    const titleMatch = li.match(/<h3[^>]*class="[^"]*base-search-card__title[^"]*"[^>]*>([\s\S]*?)<\/h3>/i);
    const title = titleMatch ? titleMatch[1].replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').trim() : '';
    if (!title) continue;

    const urnMatch = li.match(/data-entity-urn="urn:li:jobPosting:(\d+)"/i);
    const jobId = urnMatch ? urnMatch[1] : '';
    if (!jobId) continue;

    const linkMatch = li.match(/<a[^>]*class="[^"]*base-card__full-link[^"]*"[^>]*href="([^"]+)"/i);
    const jobUrl = linkMatch
      ? linkMatch[1].replace(/&amp;/g, '&').split('?')[0]
      : `https://www.linkedin.com/jobs/view/${jobId}`;

    const companyNameMatch = li.match(/class="base-search-card__subtitle"[\s\S]*?<a[^>]*>([\s\S]*?)<\/a>/i);
    const companyName = companyNameMatch
      ? companyNameMatch[1].replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').trim()
      : '';

    const companyUrlMatch = li.match(/class="base-search-card__subtitle"[\s\S]*?<a[^>]*href="([^"]+)"/i);
    const companyUrl = companyUrlMatch ? companyUrlMatch[1].split('?')[0].replace(/\/+$/, '') : '';

    const locMatch = li.match(/class="job-search-card__location"[^>]*>([\s\S]*?)<\/span>/i);
    const location = locMatch ? locMatch[1].replace(/<[^>]+>/g, '').trim() : '';

    const timeMatch = li.match(/<time[^>]*datetime="([^"]+)"[^>]*>([\s\S]*?)<\/time>/i);
    const postedDate = timeMatch ? timeMatch[1] : new Date().toISOString().split('T')[0];
    const postedDateRelative = timeMatch ? timeMatch[2].replace(/<[^>]+>/g, '').trim() : 'today';

    jobs.push({
      jobId,
      title,
      companyName,
      companyUrl,
      location,
      postedDate,
      postedDateRelative,
      jobUrl
    });
  }

  return jobs;
}

export function parseCompanyHtml(html: string, originalUrl: string): ParsedCompanyMeta {
  let linkedin_company_id = '';

  const idMatch =
    html.match(/data-semaphore-content-urn="urn:li:organization:(\d+)"/i) ||
    html.match(/data-entity-id="urn:li:organization:(\d+)"/i) ||
    html.match(/urn:li:(?:organization|fsd_company|company):(\d+)/i) ||
    html.match(/urn:li:fs_normalized_company:(\d+)/i) ||
    html.match(/urn:li:fs_miniCompany:(\d+)/i) ||
    html.match(/[cC]ompany(?:%3D|=)(?:%255B|%5B|\[)(\d+)(?:%255D|%5D|\])/i) ||
    html.match(/"companyId":\s*(\d+)/i) ||
    html.match(/currentCompanyId["']?:\s*["']?(\d+)/i) ||
    originalUrl.match(/linkedin\.com\/company\/(\d+)(?:\/|$|\?)/i);

  if (idMatch) {
    linkedin_company_id = idMatch[1];
  }

  let jsonLd: any = null;
  const jsonLdMatch = html.match(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/i);
  if (jsonLdMatch) {
    try {
      jsonLd = JSON.parse(jsonLdMatch[1]);
    } catch {
      jsonLd = null;
    }
  }

  const graph = Array.isArray(jsonLd?.['@graph']) ? jsonLd['@graph'] : [];
  const orgInGraph = graph.find((item: any) => item['@type'] === 'Organization') || jsonLd || null;

  let name = orgInGraph?.name || '';
  if (!name) {
    const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    if (titleMatch) {
      name = titleMatch[1].replace(/\s*\|\s*LinkedIn$/i, '').trim();
    }
  }

  let logo_url = orgInGraph?.logo?.contentUrl || orgInGraph?.logo || '';
  if (!logo_url) {
    const ogImgMatch = html.match(/<meta[^>]*property=["']og:image["'][^>]*content=["']([^"']+)["']/i);
    if (ogImgMatch) logo_url = ogImgMatch[1];
  }

  let industry = '';
  const indDdMatch = html.match(/Industry\s*<\/dt>\s*<dd[^>]*>([\s\S]*?)<\/dd>/i);
  if (indDdMatch) {
    industry = indDdMatch[1].replace(/<[^>]+>/g, '').trim();
  }

  let headquarters = '';
  const hqDdMatch = html.match(/Headquarters\s*<\/dt>\s*<dd[^>]*>([\s\S]*?)<\/dd>/i);
  if (hqDdMatch) {
    headquarters = hqDdMatch[1].replace(/<[^>]+>/g, '').trim();
  }

  let description = orgInGraph?.description || '';
  if (!description) {
    const ogDescMatch = html.match(/<meta[^>]*property=["']og:description["'][^>]*content=["']([^"']+)["']/i);
    if (ogDescMatch) description = ogDescMatch[1].trim();
  }

  let linkedin_headcount: number | undefined;
  const countMatch =
    html.match(/(?:Discover all|View all|See all)\s+([\d,]+)\s+employees/i) ||
    html.match(/class="face-pile__text[^"]*">[\s\S]*?([\d,]+)\s+employees/i) ||
    html.match(/([\d,]+)\s+(?:employees on LinkedIn|associated members)/i);
  if (countMatch) {
    const parsed = parseInt(countMatch[1].replace(/,/g, ''), 10);
    if (!Number.isNaN(parsed)) linkedin_headcount = parsed;
  }

  let employee_range: string | undefined;
  const sizeMatch = html.match(/Company size[\s\S]*?<dd[^>]*>([\s\S]*?)<\/dd>/i);
  if (sizeMatch) {
    employee_range = sizeMatch[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
  }

  return {
    linkedin_company_id,
    name,
    logo_url: typeof logo_url === 'string' ? logo_url : '',
    industry,
    headquarters,
    description,
    linkedin_headcount,
    employee_range
  };
}

export function cleanJobDescriptionHtml(rawHtml: string): string {
  if (!rawHtml) return '';
  return rawHtml
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<li>/gi, '• ')
    .replace(/<\/li>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;nbsp;/gi, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function cleanJobDescriptionForAi(raw?: string): string {
  if (!raw) return '';
  let text = raw
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
    .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();

  const boilerplateMarkers = [
    /\bEqual Opportunity Employer\b/i,
    /\bWe are an equal opportunity\b/i,
    /\bAccommodation for applicants\b/i,
    /\bE-Verify\b/i,
    /\bPrivacy Policy\b/i
  ];
  for (const marker of boilerplateMarkers) {
    const idx = text.search(marker);
    if (idx > 500) {
      text = text.substring(0, idx).trim();
    }
  }
  return text.slice(0, 3500);
}

export function inferSeniorityFromTitle(title: string): string | undefined {
  if (!title) return undefined;
  const t = title.toLowerCase();

  if (t.includes('intern') || t.includes('co-op') || t.includes('trainee') || t.includes('fellow')) {
    return 'Internship';
  }
  if (t.includes('director') || t.includes('head of') || t.includes('head,')) {
    return 'Director';
  }
  if (
    t.includes('vp') ||
    t.includes('vice president') ||
    t.includes('chief') ||
    t.includes('c-level') ||
    t.includes('cto') ||
    t.includes('ceo') ||
    t.includes('cfo') ||
    t.includes('president')
  ) {
    return 'Executive';
  }
  if (
    t.includes('senior') ||
    t.includes('sr.') ||
    t.includes('sr ') ||
    t.includes('lead') ||
    t.includes('staff') ||
    t.includes('principal') ||
    t.includes('architect') ||
    t.includes('manager')
  ) {
    return 'Mid-Senior level';
  }
  if (
    t.includes('junior') ||
    t.includes('jr.') ||
    t.includes('jr ') ||
    t.includes('entry') ||
    t.includes('graduate') ||
    t.includes('associate') ||
    t.includes('apprentice')
  ) {
    return 'Entry level';
  }
  return undefined;
}

export function parseJobDetailHtml(
  body: string,
  defaults?: { title?: string; company_name?: string; location?: string; posted_date_relative?: string }
): ParsedJobDetail {
  const titleMatch =
    body.match(/<h2[^>]*class="[^"]*top-card-layout__title[^"]*"[^>]*>([\s\S]*?)<\/h2>/i) ||
    body.match(/<h1[^>]*class="[^"]*top-card-layout__title[^"]*"[^>]*>([\s\S]*?)<\/h1>/i) ||
    body.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const title = titleMatch ? titleMatch[1].replace(/<[^>]+>/g, '').trim() : defaults?.title || '';

  const companyMatch =
    body.match(/<a[^>]*class="[^"]*topcard__org-name-link[^"]*"[^>]*>([\s\S]*?)<\/a>/i) ||
    body.match(/class="topcard__flavor"[^>]*>([\s\S]*?)<\/span>/i);
  const company_name = companyMatch ? companyMatch[1].replace(/<[^>]+>/g, '').trim() : defaults?.company_name || '';

  const locMatch = body.match(/class="topcard__flavor topcard__flavor--bullet"[^>]*>([\s\S]*?)<\/span>/i);
  const location = locMatch ? locMatch[1].replace(/<[^>]+>/g, '').trim() : defaults?.location || '';

  const timeMatch = body.match(/class="posted-time-ago__text[^"]*"[^>]*>([\s\S]*?)<\/span>/i);
  const posted_date_relative = timeMatch ? timeMatch[1].replace(/<[^>]+>/g, '').trim() : defaults?.posted_date_relative || '';

  const appMatch =
    body.match(/class="[^"]*num-applicants__caption[^"]*"[^>]*>([\s\S]*?)<\/(?:span|figcaption)>/i) ||
    body.match(/class="[^"]*applicants-count[^"]*"[^>]*>([\s\S]*?)<\/(?:span|figcaption)>/i) ||
    body.match(/([0-9,+]+\s+applicants?|Be among the first\s+[0-9]+\s+applicants?|Over\s+[0-9,+]+\s+applicants?)/i);
  const applicants = appMatch ? (appMatch[1] || appMatch[0]).replace(/<[^>]+>/g, '').trim().split('\n')[0].trim() : undefined;

  const descHtmlMatch =
    body.match(/class="show-more-less-html__markup[^"]*"[^>]*>([\s\S]*?)<\/div>/i) ||
    body.match(/class="description__text[^"]*"[^>]*>([\s\S]*?)<\/section>/i);
  const description_html = descHtmlMatch ? descHtmlMatch[1].trim() : '';
  const description = cleanJobDescriptionHtml(description_html);

  const criteria: Record<string, string> = {};
  for (const m of body.matchAll(
    /<li class="description__job-criteria-item">[\s\S]*?<h3[^>]*>([\s\S]*?)<\/h3>[\s\S]*?<span[^>]*>([\s\S]*?)<\/span>[\s\S]*?<\/li>/gi
  )) {
    const key = m[1].replace(/<[^>]+>/g, '').trim();
    const val = m[2].replace(/<[^>]+>/g, '').trim();
    if (key && val) criteria[key] = val;
  }

  if (!criteria['Seniority level'] || criteria['Seniority level'] === 'Not Applicable') {
    const metaDescMatch =
      body.match(/<meta\s+name="description"\s+content="([^"]+)"/i) ||
      body.match(/<meta\s+property="og:description"\s+content="([^"]+)"/i);
    if (metaDescMatch) {
      const tierMatch = metaDescMatch[1].match(/\b(Mid-Senior level|Entry level|Associate|Director|Executive|Internship)\b/i);
      if (tierMatch) criteria['Seniority level'] = tierMatch[1];
    }
  }
  if (!criteria['Seniority level'] || criteria['Seniority level'] === 'Not Applicable') {
    const inferred = inferSeniorityFromTitle(title);
    if (inferred) criteria['Seniority level'] = inferred;
  }

  let job_poster: JobPoster | undefined;
  const recruiterBlockMatch =
    body.match(/<div[^>]*class="[^"]*message-the-recruiter[^"]*"[\s\S]*?<\/div>\s*<\/div>/i) ||
    body.match(/<section[^>]*class="[^"]*message-the-recruiter[^"]*"[\s\S]*?<\/section>/i);
  const block = recruiterBlockMatch ? recruiterBlockMatch[0] : '';
  if (block) {
    const linkMatch = block.match(/href="([^"]*linkedin\.com\/in\/[^"?]+)/i);
    const profile_url = linkMatch ? linkMatch[1] : undefined;
    const nameMatch =
      block.match(/<h3[^>]*class="[^"]*base-main-card__title[^"]*"[^>]*>([\s\S]*?)<\/h3>/i) ||
      block.match(/<span[^>]*class="sr-only"[^>]*>([\s\S]*?)<\/span>/i);
    const posterName = nameMatch ? nameMatch[1].replace(/<[^>]+>/g, '').trim() : '';
    const titleM = block.match(/<h4[^>]*class="[^"]*base-main-card__subtitle[^"]*"[^>]*>([\s\S]*?)<\/h4>/i);
    const posterTitle = titleM ? titleM[1].replace(/<[^>]+>/g, '').trim() : undefined;
    const imgMatch = block.match(/<img[\s\S]*?(?:data-delayed-url|src)="([^"]+)"/i);
    let photo_url = imgMatch ? imgMatch[1].replace(/&amp;/g, '&').trim() : undefined;
    if (photo_url && (photo_url.includes('static.licdn.com') || photo_url.includes('ghost'))) {
      photo_url = undefined;
    }
    if (posterName || profile_url) {
      job_poster = {
        name: posterName || 'Job Poster',
        title: posterTitle,
        profile_url,
        photo_url
      };
    }
  }

  return {
    title,
    company_name,
    location,
    posted_date_relative,
    applicants,
    criteria,
    job_poster,
    description,
    description_html
  };
}
