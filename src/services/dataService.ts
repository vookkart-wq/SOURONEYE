import { supabase } from '@/lib/supabase';
import { apiJson } from './apiClient';
import type {
  Client,
  CreditLedgerAnalyticsResponse,
  IngestionSettings,
  JobFacetCounts,
  JobFilterState,
  MasterCompany,
  MasterJob,
  Person,
  PipelineLead,
  PipelineStage,
  RadarBucket,
  RadarBucketCounts,
  RadarMetrics
} from '@shared/types';

export interface PipelineStageConfig {
  key: PipelineStage;
  label: string;
  badgeColor: string;
  columnBg: string;
  borderColor: string;
  dotColor: string;
  description: string;
}

export const PIPELINE_STAGES: PipelineStageConfig[] = [
  {
    key: 'new_lead',
    label: 'New Leads',
    badgeColor: 'bg-amber-50 text-amber-900 border-amber-200/80',
    columnBg: 'bg-amber-50/25',
    borderColor: 'border-amber-200/80',
    dotColor: 'bg-amber-600',
    description: 'Unlocked or added to pipeline'
  },
  {
    key: 'contacted',
    label: 'Contacted',
    badgeColor: 'bg-amber-50 text-amber-900 border-amber-200/80',
    columnBg: 'bg-amber-50/25',
    borderColor: 'border-amber-200/80',
    dotColor: 'bg-amber-500',
    description: 'Outreach pitch dispatched'
  },
  {
    key: 'responded',
    label: 'Responded',
    badgeColor: 'bg-amber-100 text-amber-900 border-amber-300',
    columnBg: 'bg-amber-50/25',
    borderColor: 'border-amber-200/80',
    dotColor: 'bg-amber-600',
    description: 'Prospect replied'
  },
  {
    key: 'meeting',
    label: 'Meeting / Call',
    badgeColor: 'bg-amber-50 text-amber-900 border-amber-200/80',
    columnBg: 'bg-amber-50/25',
    borderColor: 'border-amber-200/80',
    dotColor: 'bg-amber-600',
    description: 'Introductory call scheduled'
  },
  {
    key: 'negotiation',
    label: 'Negotiation',
    badgeColor: 'bg-orange-50 text-orange-950 border-orange-200/80',
    columnBg: 'bg-amber-50/25',
    borderColor: 'border-amber-200/80',
    dotColor: 'bg-orange-600',
    description: 'Fee or mandate terms active'
  },
  {
    key: 'won',
    label: 'Won / Placed',
    badgeColor: 'bg-amber-200 text-amber-950 font-bold border-amber-300',
    columnBg: 'bg-amber-50/25',
    borderColor: 'border-amber-200/80',
    dotColor: 'bg-amber-600',
    description: 'Mandate secured'
  },
  {
    key: 'archived',
    label: 'Archived',
    badgeColor: 'bg-slate-100 text-slate-600 border-slate-200',
    columnBg: 'bg-slate-50/60',
    borderColor: 'border-slate-200',
    dotColor: 'bg-slate-400',
    description: 'Closed or paused'
  }
];

function normalizeClientRow(row: any): Client {
  const aiSettings = row?.ai_settings && typeof row.ai_settings === 'object' ? row.ai_settings : {};
  return {
    ...row,
    ingestion_settings: aiSettings.ingestion_settings ?? row?.ingestion_settings ?? undefined
  } as Client;
}

// ── Clients ──────────────────────────────────────────────────────────────────

export async function fetchClients(): Promise<Client[]> {
  try {
    const res = await apiJson<{ clients: Client[] }>('/api/clients');
    if (Array.isArray(res?.clients)) {
      return res.clients.map(normalizeClientRow);
    }
  } catch {
    // Fallback to direct RLS-scoped Supabase query
  }
  const { data, error } = await supabase.from('clients').select('*').order('name', { ascending: true });
  if (error) return [];
  return (data || []).map(normalizeClientRow);
}

export async function fetchClientsWithStats(): Promise<Array<Client & { tamCount: number; usersCount: number }>> {
  const [clientsList, usersRes] = await Promise.all([
    fetchClients(),
    supabase.from('client_users').select('client_id')
  ]);
  const userCounts: Record<string, number> = {};
  (usersRes.data || []).forEach((u: any) => {
    if (u.client_id) userCounts[u.client_id] = (userCounts[u.client_id] || 0) + 1;
  });

  // Read per-client TAM totals from 24h metrics_summary in 1 query (instead of N parallel COUNT(*) calls)
  const tamCountsMap: Record<string, number> = {};
  const { data: summaryRows } = await supabase
    .from('metrics_summary')
    .select('client_id, client_tam_companies')
    .not('client_id', 'is', null);

  if (summaryRows && summaryRows.length > 0) {
    for (const s of summaryRows) {
      if (s.client_id) tamCountsMap[s.client_id] = Number(s.client_tam_companies) || 0;
    }
  }

  return clientsList.map((c) => ({
    ...c,
    tamCount: tamCountsMap[c.id] || 0,
    usersCount: userCounts[c.id] || 0
  }));
}

export async function createClientWorkspace(name: string, slug?: string): Promise<Client> {
  const payload: Record<string, any> = { name };
  if (slug && slug.trim()) payload.slug = slug.trim();
  const res = await apiJson<{ client: Client }>('/api/clients', {
    method: 'POST',
    body: JSON.stringify(payload)
  });
  return normalizeClientRow(res.client);
}

export async function updateClientWorkspace(
  clientId: string,
  patch: Partial<Pick<Client, 'name' | 'slug' | 'ai_settings' | 'ingestion_settings'>>
): Promise<Client> {
  const res = await apiJson<{ client: Client }>(`/api/clients/${clientId}`, {
    method: 'PATCH',
    body: JSON.stringify(patch)
  });
  return normalizeClientRow(res.client);
}

export async function deleteClientWorkspace(clientId: string): Promise<void> {
  await apiJson(`/api/clients/${clientId}`, { method: 'DELETE' });
}

// ── Radar Metrics & Jobs ─────────────────────────────────────────────────────

export async function recountMetricsSummary(clientId?: string | null): Promise<{
  success: boolean;
  refreshedAt?: string;
  clientsRefreshed?: number;
}> {
  return apiJson('/api/admin/metrics/recount', {
    method: 'POST',
    body: JSON.stringify({ clientId: clientId || null })
  });
}

export async function fetchTodayJobsCount(clientId?: string | null): Promise<number> {
  const d24h = new Date(Date.now() - 24 * 3600_000).toISOString();
  const selectCols = clientId
    ? 'id, master_companies!inner(client_tams!inner(client_id))'
    : 'id';
  let q = supabase
    .from('master_jobs')
    .select(selectCols, { count: 'exact', head: true })
    .eq('status', 'ACTIVE')
    .gte('posted_date', d24h);
  if (clientId) q = q.eq('master_companies.client_tams.client_id', clientId);
  const { count, error } = await q;
  if (error) return 0;
  return count || 0;
}

export async function fetchRadarMetrics(clientId?: string | null): Promise<RadarMetrics> {
  const { data, error } = await supabase.rpc('get_radar_metrics', {
    p_client_id: clientId || null
  });
  if (error || !data) {
    return {
      totalMasterCompanies: 0,
      clientTamCompanies: 0,
      activePoolCompanies: 0,
      pendingEnrichmentCompanies: 0,
      blacklistedCompanies: 0,
      jobsToday: 0,
      jobsWeek: 0,
      jobsMonth: 0,
      jobsOlder: 0,
      totalJobs: 0,
      totalPeople: 0,
      refreshedAt: null
    };
  }
  return data as RadarMetrics;
}

export async function fetchRadarBucketCounts(params: {
  clientId?: string | null;
  search?: string;
  filters?: JobFilterState;
}): Promise<RadarBucketCounts> {
  const { clientId, search, filters } = params;
  const { data, error } = await supabase.rpc('get_filtered_radar_bucket_counts', {
    p_client_id: clientId || null,
    p_search: search?.trim() || null,
    p_workplace_types: filters?.workplaceTypes?.length ? filters.workplaceTypes : null,
    p_seniority_levels: filters?.seniorityLevels?.length ? filters.seniorityLevels : null,
    p_employment_types: filters?.employmentTypes?.length ? filters.employmentTypes : null,
    p_departments: filters?.departments?.length ? filters.departments : null,
    p_country_regions: filters?.countryRegions?.length ? filters.countryRegions : null,
    p_location_query: filters?.locationQuery?.trim() || null
  });
  if (error || !data) return { today: 0, week: 0, month: 0, older: 0, all: 0 };
  return {
    today: Number(data.today) || 0,
    week: Number(data.week) || 0,
    month: Number(data.month) || 0,
    older: Number(data.older) || 0,
    all: Number(data.all) || 0
  };
}

export async function fetchJobFacetCounts(clientId?: string | null, search?: string): Promise<JobFacetCounts> {
  const { data, error } = await supabase.rpc('get_job_facet_counts', {
    p_client_id: clientId || null,
    p_search: search?.trim() || null
  });
  if (error || !data) {
    return {
      workplace_type: {},
      seniority_level: {},
      employment_type: {},
      department: {},
      country_region: {}
    };
  }
  return data as JobFacetCounts;
}

function applyJobFilters(q: any, bucket: RadarBucket, search?: string, filters?: JobFilterState) {
  const now = Date.now();
  const d24h = new Date(now - 24 * 3600_000).toISOString();
  const d7d = new Date(now - 7 * 24 * 3600_000).toISOString();
  const d30d = new Date(now - 30 * 24 * 3600_000).toISOString();

  if (bucket === 'today') q = q.gte('posted_date', d24h);
  else if (bucket === 'week') q = q.gte('posted_date', d7d).lt('posted_date', d24h);
  else if (bucket === 'month') q = q.gte('posted_date', d30d).lt('posted_date', d7d);
  else if (bucket === 'older') q = q.lt('posted_date', d30d);

  if (search?.trim()) {
    const term = search.trim();
    q = q.or(`title.ilike.%${term}%,company_name.ilike.%${term}%,location.ilike.%${term}%`);
  }
  if (filters?.workplaceTypes?.length) q = q.in('workplace_type', filters.workplaceTypes);
  if (filters?.seniorityLevels?.length) q = q.in('seniority_level', filters.seniorityLevels);
  if (filters?.employmentTypes?.length) q = q.in('employment_type', filters.employmentTypes);
  if (filters?.departments?.length) q = q.in('department', filters.departments);
  if (filters?.countryRegions?.length) q = q.in('country_region', filters.countryRegions);
  if (filters?.locationQuery?.trim()) q = q.ilike('location', `%${filters.locationQuery.trim()}%`);

  return q;
}

export async function fetchJobsList(params: {
  bucket: RadarBucket;
  clientId?: string | null;
  search?: string;
  page?: number;
  pageSize?: number;
  filters?: JobFilterState;
}): Promise<{ jobs: MasterJob[]; hasMore: boolean; totalCount: number }> {
  const { bucket, clientId, search, page = 1, pageSize = 25, filters } = params;
  const from = (page - 1) * pageSize;
  const to = from + pageSize; // fetch +1 row to detect next page without exact COUNT(*)

  const selectCols = clientId
    ? '*, master_companies!inner(id, name, domain, logo_url, employee_range, linkedin_headcount, client_tams!inner(client_id))'
    : '*, master_companies(id, name, domain, logo_url, employee_range, linkedin_headcount)';

  let q = supabase.from('master_jobs').select(selectCols).eq('status', 'ACTIVE');
  if (clientId) q = q.eq('master_companies.client_tams.client_id', clientId);

  q = applyJobFilters(q, bucket, search, filters)
    .order('posted_date', { ascending: false })
    .range(from, to);

  const { data, error } = await q;
  if (error) throw new Error(error.message);

  const rows = data || [];
  const hasMore = rows.length > pageSize;
  const pageRows = hasMore ? rows.slice(0, pageSize) : rows;

  const jobs: MasterJob[] = pageRows.map((row: any) => ({
    ...row,
    company_name: row.master_companies?.name || row.company_name,
    company_domain: row.master_companies?.domain || undefined,
    company_logo: row.master_companies?.logo_url || undefined,
    company_employee_range: row.master_companies?.employee_range || undefined,
    company_linkedin_headcount: row.master_companies?.linkedin_headcount || undefined
  }));

  return { jobs, hasMore, totalCount: from + jobs.length };
}

export async function fetchAllMatchingJobIds(params: {
  bucket: RadarBucket;
  clientId?: string | null;
  search?: string;
  filters?: JobFilterState;
}): Promise<string[]> {
  const { bucket, clientId, search, filters } = params;
  const selectCols = clientId
    ? 'id, master_companies!inner(client_tams!inner(client_id))'
    : 'id';

  const ids: string[] = [];
  const PAGE = 1000;
  let offset = 0;
  while (ids.length < 10_000) {
    let q = supabase.from('master_jobs').select(selectCols).eq('status', 'ACTIVE');
    if (clientId) q = q.eq('master_companies.client_tams.client_id', clientId);
    q = applyJobFilters(q, bucket, search, filters)
      .order('posted_date', { ascending: false })
      .range(offset, offset + PAGE - 1);

    const { data, error } = await q;
    if (error || !data || data.length === 0) break;
    ids.push(...data.map((r: any) => r.id));
    if (data.length < PAGE) break;
    offset += PAGE;
  }
  return ids;
}

export async function hydrateJobOnServer(jobId: string): Promise<MasterJob | null> {
  const res = await apiJson<{ success: boolean; job: MasterJob }>(`/api/jobs/${jobId}/hydrate`, {
    method: 'POST'
  });
  return res.job || null;
}

// ── Companies & Top Hiring ───────────────────────────────────────────────────

export async function fetchCompaniesList(params: {
  clientId?: string | null;
  search?: string;
  statusFilter?: string;
  page?: number;
  pageSize?: number;
}): Promise<{ companies: MasterCompany[]; hasMore: boolean; totalCount: number }> {
  const { clientId, search, statusFilter = 'all', page = 1, pageSize = 25 } = params;
  const from = (page - 1) * pageSize;
  const to = from + pageSize; // fetch +1 row to detect next page without exact COUNT(*)

  const selectCols = clientId
    ? '*, client_tams!inner(client_id)'
    : '*';

  let q = supabase.from('master_companies').select(selectCols);
  if (clientId) q = q.eq('client_tams.client_id', clientId);
  if (statusFilter !== 'all') q = q.eq('status', statusFilter);
  if (search?.trim()) {
    const t = search.trim();
    q = q.or(`name.ilike.%${t}%,domain.ilike.%${t}%,industry.ilike.%${t}%`);
  }

  q = q.order('updated_at', { ascending: false }).range(from, to);
  const { data, error } = await q;
  if (error) throw new Error(error.message);

  const rows = (data || []) as unknown as MasterCompany[];
  const hasMore = rows.length > pageSize;
  const companies = hasMore ? rows.slice(0, pageSize) : rows;
  return { companies, hasMore, totalCount: from + companies.length };
}

export async function queuePendingEnrichment(params: {
  clientId?: string | null;
  mode?: 'pending' | 'failed' | 'both';
  limit?: number | 'all';
  concurrency?: number;
}) {
  return apiJson<{ success: boolean; queued: number; skippedAlreadyQueued?: number }>('/api/companies/enrich-pending', {
    method: 'POST',
    body: JSON.stringify({
      clientId: params.clientId ?? null,
      mode: params.mode ?? 'pending',
      limit: params.limit ?? 50,
      ...(params.concurrency ? { concurrency: params.concurrency } : {})
    })
  });
}

export async function fetchTopHiringAccountsList(params: {
  clientId?: string | null;
  search?: string;
  page?: number;
  pageSize?: number;
}): Promise<{ companies: MasterCompany[]; hasMore: boolean; totalCount: number }> {
  const { clientId, search = '', page = 1, pageSize = 25 } = params;
  const { data, error } = await supabase.rpc('get_top_hiring_companies', {
    p_client_id: clientId || null,
    p_search: search.trim() || null,
    p_limit: pageSize + 1,
    p_offset: (page - 1) * pageSize
  });
  if (error || !data) return { companies: [], hasMore: false, totalCount: 0 };
  const hasMore = data.length > pageSize;
  const sliced = hasMore ? data.slice(0, pageSize) : data;
  return {
    companies: sliced.map((c: any) => ({
      ...c,
      job_count: Number(c.job_count) || 0,
      contacts_count: Number(c.contacts_count) || 0
    })),
    hasMore,
    totalCount: (page - 1) * pageSize + sliced.length
  };
}

// ── People Directory & Enrichment ────────────────────────────────────────────

export async function fetchPeopleMetrics(clientId?: string | null): Promise<{
  totalPeople: number;
  verifiedEmails: number;
  leadershipCount: number;
  engineeringCount: number;
}> {
  const { data, error } = await supabase.rpc('get_people_metrics', { p_client_id: clientId || null });
  if (error || !data) {
    return { totalPeople: 0, verifiedEmails: 0, leadershipCount: 0, engineeringCount: 0 };
  }
  return data;
}

export async function fetchUnlockedPersonIdsForCompany(
  clientId: string,
  personIds: string[]
): Promise<Set<string>> {
  const unlocked = new Set<string>();
  if (!clientId || !personIds || personIds.length === 0) return unlocked;

  for (let i = 0; i < personIds.length; i += 200) {
    const chunk = personIds.slice(i, i + 200);
    const { data } = await supabase
      .from('client_unlocked_people')
      .select('person_id')
      .eq('client_id', clientId)
      .in('person_id', chunk);
    if (data) {
      for (const row of data) {
        if (row.person_id) unlocked.add(row.person_id);
      }
    }
  }
  return unlocked;
}

function getPersonEnrichmentWeight(p: any): number {
  let score = 0;
  if (p.work_email) score += 20;
  if (
    p.raw_data?.resume_data?.experiences?.length ||
    p.raw_data?.resume_data?.educations?.length ||
    p.raw_data?.contact_data?.contact_current_experiences?.length ||
    p.raw_data?.experiences?.length ||
    p.raw_data?.educations?.length
  ) {
    score += 10;
  }
  if (p.phone) score += 5;
  if (p.leadocean_id || p.ai_ark_id) score += 2;
  return score;
}

export async function fetchPeopleList(params: {
  clientId?: string | null;
  domains?: string[];
  companyId?: string | null;
  companySize?: string;
  country?: string;
  standardizedRole?: string;
  seniority?: string;
  viewMode?: 'admin' | 'client';
  excludeRawData?: boolean;
  search?: string;
  page?: number;
  pageSize?: number;
}): Promise<{ people: Person[]; hasMore: boolean; totalCount: number }> {
  const {
    clientId,
    domains = [],
    companyId,
    companySize,
    country,
    standardizedRole,
    seniority,
    viewMode,
    excludeRawData = false,
    search,
    page = 1,
    pageSize = 25
  } = params;
  const from = (page - 1) * pageSize;
  const to = from + pageSize; // fetch +1 row to detect next page without exact COUNT(*)

  const personCols = excludeRawData
    ? 'id, company_id, full_name, first_name, last_name, title, standardized_title, department, seniority, location, has_mobile, phone, leadocean_id, ai_ark_id, linkedin_url, work_email, email_status, created_at'
    : '*';

  const selectJoin = clientId
    ? `${personCols}, master_companies!inner(id, name, domain, logo_url, employee_range, industry, headquarters, description, linkedin_headcount, linkedin_url, client_tams!inner(client_id))`
    : `${personCols}, master_companies!inner(id, name, domain, logo_url, employee_range, industry, headquarters, description, linkedin_headcount, linkedin_url)`;

  let q = supabase.from('people').select(selectJoin);
  if (clientId) q = q.eq('master_companies.client_tams.client_id', clientId);
  if (companyId) q = q.eq('company_id', companyId);

  if (domains.length > 0) {
    const clean = domains
      .map((d) => d.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0])
      .filter(Boolean);
    if (clean.length > 0) q = q.in('master_companies.domain', clean);
  }
  if (companySize && companySize !== 'all') q = q.eq('master_companies.employee_range', companySize);
  if (country && country !== 'all') q = q.ilike('location', `%${country}%`);
  if (standardizedRole && standardizedRole !== 'all') {
    q = q.or(`standardized_title.ilike.%${standardizedRole}%,title.ilike.%${standardizedRole}%`);
  }
  if (seniority && seniority !== 'all') {
    if (seniority === 'c_suite') {
      q = q.or(
        'seniority.ilike.%c_suite%,seniority.ilike.%cxo%,title.ilike.%chief%,title.ilike.%ceo%,title.ilike.%cto%,title.ilike.%cfo%,title.ilike.%coo%,title.ilike.%cro%,title.ilike.%cpo%'
      );
    } else if (seniority === 'vp') {
      q = q.or('seniority.ilike.%vp%,seniority.ilike.%vice%,title.ilike.%vp %,title.ilike.%vice president%');
    } else {
      q = q.or(`seniority.ilike.%${seniority}%,title.ilike.%${seniority}%`);
    }
  }
  if (search?.trim()) {
    const t = search.trim();
    q = q.or(`full_name.ilike.%${t}%,title.ilike.%${t}%,work_email.ilike.%${t}%`);
  }

  q = q.order('created_at', { ascending: false }).range(from, to);
  const { data, error } = await q;
  if (error) throw new Error(error.message);

  const fetchedRows = data || [];
  const hasMore = fetchedRows.length > pageSize;
  const rawRows = hasMore ? fetchedRows.slice(0, pageSize) : fetchedRows;
  let unlockedSet = new Set<string>();
  const shouldMask = Boolean(clientId && viewMode === 'client');
  if (shouldMask && rawRows.length > 0) {
    unlockedSet = await fetchUnlockedPersonIdsForCompany(
      clientId!,
      rawRows.map((r: any) => r.id)
    );
  }

  const people: Person[] = rawRows.map((row: any) => {
    const isUnlocked = !shouldMask || unlockedSet.has(row.id);
    return {
      ...row,
      work_email: isUnlocked ? row.work_email : undefined,
      email_status: isUnlocked ? row.email_status : 'unverified',
      company_name: row.master_companies?.name,
      company_domain: row.master_companies?.domain,
      company_logo: row.master_companies?.logo_url,
      company_employee_range: row.master_companies?.employee_range,
      company_industry: row.master_companies?.industry,
      company_headquarters: row.master_companies?.headquarters,
      company_description: row.master_companies?.description,
      company_linkedin_headcount: row.master_companies?.linkedin_headcount,
      company_linkedin_url: row.master_companies?.linkedin_url,
      linkedin_posts: excludeRawData ? undefined : row.raw_data?.linkedin_posts || undefined
    };
  });

  people.sort((a, b) => getPersonEnrichmentWeight(b) - getPersonEnrichmentWeight(a));

  return { people, hasMore, totalCount: from + people.length };
}

export async function fetchPersonFullDetails(personId: string): Promise<Person | null> {
  try {
    const { data, error } = await supabase
      .from('people')
      .select(
        '*, master_companies(id, name, domain, logo_url, description, headquarters, employee_range, industry, linkedin_url, linkedin_headcount)'
      )
      .eq('id', personId)
      .maybeSingle();

    if (error || !data) return null;
    const comp = (data as any).master_companies;
    return {
      ...(data as any),
      company_name: comp?.name,
      company_domain: comp?.domain,
      company_logo: comp?.logo_url,
      company_description: comp?.description,
      company_headquarters: comp?.headquarters,
      company_employee_range: comp?.employee_range,
      company_industry: comp?.industry,
      company_linkedin_headcount: comp?.linkedin_headcount,
      company_linkedin_url: comp?.linkedin_url
    } as Person;
  } catch {
    return null;
  }
}

export async function fetchCompanyPeople(companyId: string): Promise<Person[]> {
  const { data, error } = await supabase
    .from('people')
    .select(
      '*, master_companies(name, domain, logo_url, employee_range, industry, headquarters, description, linkedin_headcount, linkedin_url)'
    )
    .eq('company_id', companyId)
    .order('created_at', { ascending: false })
    .limit(1000);
  if (error) return [];
  return (data || []).map((row: any) => ({
    ...row,
    company_name: row.master_companies?.name,
    company_domain: row.master_companies?.domain,
    company_logo: row.master_companies?.logo_url,
    company_employee_range: row.master_companies?.employee_range,
    company_industry: row.master_companies?.industry,
    company_headquarters: row.master_companies?.headquarters,
    company_description: row.master_companies?.description,
    company_linkedin_headcount: row.master_companies?.linkedin_headcount,
    company_linkedin_url: row.master_companies?.linkedin_url
  })) as Person[];
}

export async function scanCompanyRoster(
  companyId: string,
  clientId?: string | null,
  forceRefresh = false,
  ingestionSettings?: IngestionSettings
) {
  return apiJson<{ success: boolean; totalFound: number; contactsSaved: number; skipped?: boolean; reason?: string }>(
    '/api/people/roster',
    {
      method: 'POST',
      body: JSON.stringify({
        companyId,
        clientId: clientId || null,
        forceRefresh,
        ...(ingestionSettings ? { ingestionSettings } : {})
      })
    }
  );
}

export async function enrichSinglePerson(personId: string, clientId?: string | null, forceRefresh = false) {
  return apiJson<{ success: boolean; person: Person; cached?: boolean }>(`/api/people/${personId}/enrich`, {
    method: 'POST',
    body: JSON.stringify({ clientId: clientId || null, forceRefresh })
  });
}

export async function unlockPersonMobile(personId: string, clientId?: string | null) {
  return apiJson<{ success: boolean; phone?: string; error?: string }>(`/api/people/${personId}/unlock-mobile`, {
    method: 'POST',
    body: JSON.stringify({ clientId: clientId || null })
  });
}

export async function verifyPersonEmail(
  personId: string,
  clientId?: string | null,
  options: { allowSafeCatchAll?: boolean; unlockToPipeline?: boolean; forceRetry?: boolean } = {}
) {
  return apiJson<{
    success: boolean;
    verifiedEmail?: string;
    emailStatus: string;
    isCatchAll?: boolean;
    cached?: boolean;
    error?: string;
  }>(`/api/people/${personId}/verify-email`, {
    method: 'POST',
    body: JSON.stringify({ clientId: clientId || null, ...options })
  });
}

export async function unlockPersonToPipeline(
  personId: string,
  clientId: string,
  stage: PipelineStage = 'new_lead',
  source = 'manual_unlock'
) {
  return apiJson(`/api/people/${personId}/unlock`, {
    method: 'POST',
    body: JSON.stringify({ clientId, stage, source })
  });
}

// ── Pipeline CRM ─────────────────────────────────────────────────────────────

export async function fetchPipelineLeads(clientId?: string | null, search = ''): Promise<PipelineLead[]> {
  const { data, error } = await supabase.rpc('get_client_pipeline', {
    p_client_id: clientId || null,
    p_search: search.trim() || null
  });
  if (error || !data) return [];
  return data as PipelineLead[];
}

export async function fetchPipelineCount(clientId?: string | null): Promise<number> {
  let q = supabase.from('client_unlocked_people').select('id', { count: 'exact', head: true });
  if (clientId) q = q.eq('client_id', clientId);
  const { count } = await q;
  return count || 0;
}

export async function updateLeadStage(leadId: string, stage: PipelineStage): Promise<void> {
  const { error } = await supabase
    .from('client_unlocked_people')
    .update({ stage, updated_at: new Date().toISOString() })
    .eq('id', leadId);
  if (error) throw new Error(error.message);
}

export async function updateLeadNotes(leadId: string, notes: string): Promise<void> {
  const { error } = await supabase
    .from('client_unlocked_people')
    .update({ notes, updated_at: new Date().toISOString() })
    .eq('id', leadId);
  if (error) throw new Error(error.message);
}

export async function deletePipelineLead(leadId: string): Promise<void> {
  const { error } = await supabase.from('client_unlocked_people').delete().eq('id', leadId);
  if (error) throw new Error(error.message);
}

// ── Monitored People ─────────────────────────────────────────────────────────

export async function getMonitoredPeopleCount(clientId?: string | null) {
  if (clientId) {
    const { data } = await supabase
      .from('clients')
      .select('id, monitored_people_count, monitored_companies_count, monitored_people_last_synced_at')
      .eq('id', clientId)
      .maybeSingle();

    return {
      count: data?.monitored_people_count ?? 0,
      companyCount: data?.monitored_companies_count ?? 0,
      lastRefreshedAt: data?.monitored_people_last_synced_at || new Date().toISOString()
    };
  }

  const { data } = await supabase
    .from('clients')
    .select('id, monitored_people_count, monitored_companies_count, monitored_people_last_synced_at');

  const rows = data || [];
  let totalCount = 0;
  let totalCompanies = 0;
  let latestSync: string | null = null;

  for (const r of rows) {
    totalCount += Number(r.monitored_people_count) || 0;
    totalCompanies += Number(r.monitored_companies_count) || 0;
    if (r.monitored_people_last_synced_at && (!latestSync || r.monitored_people_last_synced_at > latestSync)) {
      latestSync = r.monitored_people_last_synced_at;
    }
  }

  return {
    count: totalCount,
    companyCount: totalCompanies,
    lastRefreshedAt: latestSync || new Date().toISOString()
  };
}

export async function updateMonitoredPeopleCount(clientId: string, peopleCount: number, companyCount: number) {
  const { error } = await supabase
    .from('clients')
    .update({
      monitored_people_count: peopleCount,
      monitored_companies_count: companyCount,
      monitored_people_last_synced_at: new Date().toISOString()
    })
    .eq('id', clientId);
  if (error) throw new Error(error.message);
}

// ── Exports, Ledger & Daily Radar ────────────────────────────────────────────

export async function fetchExportsList(clientId?: string | null) {
  const qs = clientId ? `?clientId=${encodeURIComponent(clientId)}` : '';
  return apiJson<{ exports: any[] }>(`/api/exports${qs}`);
}

export async function queueJobsExport(jobIds: string[], name: string, clientId?: string | null) {
  return apiJson('/api/exports', {
    method: 'POST',
    body: JSON.stringify({ jobIds, name, clientId: clientId || null })
  });
}

export async function deleteExportItem(exportId: string) {
  return apiJson(`/api/exports/${exportId}`, { method: 'DELETE' });
}

export async function fetchCreditLedgerEntries(clientId?: string | null) {
  let q = supabase
    .from('api_credit_ledger')
    .select('*, clients(name)')
    .order('created_at', { ascending: false })
    .limit(200);
  if (clientId) q = q.eq('client_id', clientId);
  const { data, error } = await q;
  if (error) return [];
  return data || [];
}

export async function fetchCreditLedgerAnalytics(params: {
  page?: number;
  pageSize?: number;
  provider?: string;
  clientId?: string | null;
} = {}): Promise<CreditLedgerAnalyticsResponse> {
  const qs = new URLSearchParams();
  if (params.page) qs.set('page', String(params.page));
  if (params.pageSize) qs.set('pageSize', String(params.pageSize));
  if (params.provider && params.provider !== 'all') qs.set('provider', params.provider);
  if (params.clientId && params.clientId !== 'all') qs.set('clientId', params.clientId);
  const query = qs.toString();
  return apiJson<CreditLedgerAnalyticsResponse>(`/api/credit-ledger${query ? `?${query}` : ''}`);
}

export async function fetchLiveProviderBalances() {
  return apiJson<{ leadocean: any; reoon: any }>('/api/credit-ledger/balances');
}

export async function fetchDailyRadarSchedule() {
  return apiJson('/api/daily-radar/schedule');
}

export async function updateDailyRadarSchedule(patch: { enabled?: boolean; intervalHours?: number }) {
  return apiJson('/api/daily-radar/schedule', {
    method: 'POST',
    body: JSON.stringify(patch)
  });
}

export async function triggerDailyRadarNow(options: { concurrency?: number; maxCompaniesPerRun?: number } = {}) {
  return apiJson('/api/daily-radar/run-now', {
    method: 'POST',
    body: JSON.stringify(options)
  });
}

export async function recoverDailyRadarLock(): Promise<{ ok: boolean; recovered?: boolean; message?: string }> {
  const res = await apiJson<{ ok?: boolean; success?: boolean; recovered?: boolean; message?: string }>(
    '/api/daily-radar/recover',
    { method: 'POST' }
  );
  return {
    ok: Boolean(res.ok ?? res.success ?? true),
    recovered: res.recovered,
    message: res.message
  };
}

export async function fetchDailyRadarRuns() {
  return apiJson<{ runs: any[] }>('/api/daily-radar/runs');
}
