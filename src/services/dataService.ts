import { supabase } from '@/lib/supabase';
import { apiJson } from './apiClient';
import type {
  Client,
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

// ── Clients ──────────────────────────────────────────────────────────────────

export async function fetchClients(): Promise<Client[]> {
  const { data, error } = await supabase.from('clients').select('*').order('name', { ascending: true });
  if (error) return [];
  return (data || []) as Client[];
}

export async function fetchClientsWithStats(): Promise<Array<Client & { tamCount: number; usersCount: number }>> {
  const [clientsRes, usersRes] = await Promise.all([
    supabase.from('clients').select('*').order('name', { ascending: true }),
    supabase.from('client_users').select('client_id')
  ]);
  const clients = (clientsRes.data || []) as Client[];
  const userCounts: Record<string, number> = {};
  (usersRes.data || []).forEach((u: any) => {
    if (u.client_id) userCounts[u.client_id] = (userCounts[u.client_id] || 0) + 1;
  });

  const tamCounts = await Promise.all(
    clients.map(async (c) => {
      const { count } = await supabase
        .from('client_tams')
        .select('company_id', { count: 'exact', head: true })
        .eq('client_id', c.id);
      return count || 0;
    })
  );

  return clients.map((c, idx) => ({
    ...c,
    tamCount: tamCounts[idx] || 0,
    usersCount: userCounts[c.id] || 0
  }));
}

export async function createClientWorkspace(name: string): Promise<Client> {
  const res = await apiJson<{ client: Client }>('/api/clients', {
    method: 'POST',
    body: JSON.stringify({ name })
  });
  return res.client;
}

export async function deleteClientWorkspace(clientId: string): Promise<void> {
  await apiJson(`/api/clients/${clientId}`, { method: 'DELETE' });
}

// ── Radar Metrics & Jobs ─────────────────────────────────────────────────────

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
      totalJobs: 0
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
}): Promise<{ jobs: MasterJob[]; totalCount: number }> {
  const { bucket, clientId, search, page = 1, pageSize = 25, filters } = params;
  const from = (page - 1) * pageSize;
  const to = from + pageSize - 1;

  const selectCols = clientId
    ? '*, master_companies!inner(id, name, domain, logo_url, employee_range, linkedin_headcount, client_tams!inner(client_id))'
    : '*, master_companies(id, name, domain, logo_url, employee_range, linkedin_headcount)';

  let q = supabase.from('master_jobs').select(selectCols, { count: 'exact' }).eq('status', 'ACTIVE');
  if (clientId) q = q.eq('master_companies.client_tams.client_id', clientId);

  q = applyJobFilters(q, bucket, search, filters)
    .order('posted_date', { ascending: false })
    .range(from, to);

  const { data, count, error } = await q;
  if (error) throw new Error(error.message);

  const jobs: MasterJob[] = (data || []).map((row: any) => ({
    ...row,
    company_name: row.master_companies?.name || row.company_name,
    company_domain: row.master_companies?.domain || undefined,
    company_logo: row.master_companies?.logo_url || undefined,
    company_employee_range: row.master_companies?.employee_range || undefined,
    company_linkedin_headcount: row.master_companies?.linkedin_headcount || undefined
  }));

  return { jobs, totalCount: count || 0 };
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

  let q = supabase.from('master_jobs').select(selectCols).eq('status', 'ACTIVE');
  if (clientId) q = q.eq('master_companies.client_tams.client_id', clientId);
  q = applyJobFilters(q, bucket, search, filters).order('posted_date', { ascending: false }).limit(2000);

  const { data } = await q;
  return (data || []).map((r: any) => r.id);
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
}): Promise<{ companies: MasterCompany[]; totalCount: number }> {
  const { clientId, search, statusFilter = 'all', page = 1, pageSize = 25 } = params;
  const from = (page - 1) * pageSize;
  const to = from + pageSize - 1;

  const selectCols = clientId
    ? '*, client_tams!inner(client_id)'
    : '*';

  let q = supabase.from('master_companies').select(selectCols, { count: 'exact' });
  if (clientId) q = q.eq('client_tams.client_id', clientId);
  if (statusFilter !== 'all') q = q.eq('status', statusFilter);
  if (search?.trim()) {
    const t = search.trim();
    q = q.or(`name.ilike.%${t}%,domain.ilike.%${t}%,industry.ilike.%${t}%`);
  }

  q = q.order('updated_at', { ascending: false }).range(from, to);
  const { data, count, error } = await q;
  if (error) throw new Error(error.message);

  return { companies: (data || []) as unknown as MasterCompany[], totalCount: count || 0 };
}

export async function fetchTopHiringAccountsList(params: {
  clientId?: string | null;
  search?: string;
  page?: number;
  pageSize?: number;
}): Promise<{ companies: MasterCompany[]; totalCount: number }> {
  const { clientId, search = '', page = 1, pageSize = 25 } = params;
  const { data, error } = await supabase.rpc('get_top_hiring_companies', {
    p_client_id: clientId || null,
    p_search: search.trim() || null,
    p_limit: pageSize,
    p_offset: (page - 1) * pageSize
  });
  if (error || !data) return { companies: [], totalCount: 0 };
  const totalCount = data.length > 0 ? Number(data[0].total_count) : 0;
  return {
    companies: data.map((c: any) => ({
      ...c,
      job_count: Number(c.job_count) || 0,
      contacts_count: Number(c.contacts_count) || 0
    })),
    totalCount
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

export async function fetchPeopleList(params: {
  clientId?: string | null;
  domains?: string[];
  companyId?: string | null;
  companySize?: string;
  country?: string;
  standardizedRole?: string;
  search?: string;
  page?: number;
  pageSize?: number;
}): Promise<{ people: Person[]; totalCount: number }> {
  const {
    clientId,
    domains = [],
    companyId,
    companySize,
    country,
    standardizedRole,
    search,
    page = 1,
    pageSize = 25
  } = params;
  const from = (page - 1) * pageSize;
  const to = from + pageSize - 1;

  const selectJoin = clientId
    ? '*, master_companies!inner(id, name, domain, logo_url, employee_range, industry, headquarters, description, linkedin_headcount, linkedin_url, client_tams!inner(client_id))'
    : '*, master_companies!inner(id, name, domain, logo_url, employee_range, industry, headquarters, description, linkedin_headcount, linkedin_url)';

  let q = supabase.from('people').select(selectJoin, { count: 'exact' });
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
  if (search?.trim()) {
    const t = search.trim();
    q = q.or(`full_name.ilike.%${t}%,title.ilike.%${t}%,work_email.ilike.%${t}%`);
  }

  q = q.order('created_at', { ascending: false }).range(from, to);
  const { data, count, error } = await q;
  if (error) throw new Error(error.message);

  const people: Person[] = (data || []).map((row: any) => ({
    ...row,
    company_name: row.master_companies?.name,
    company_domain: row.master_companies?.domain,
    company_logo: row.master_companies?.logo_url,
    company_employee_range: row.master_companies?.employee_range,
    company_industry: row.master_companies?.industry,
    company_headquarters: row.master_companies?.headquarters,
    company_description: row.master_companies?.description,
    company_linkedin_headcount: row.master_companies?.linkedin_headcount,
    company_linkedin_url: row.master_companies?.linkedin_url,
    linkedin_posts: row.raw_data?.linkedin_posts || undefined
  }));

  return { people, totalCount: count || 0 };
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

export async function scanCompanyRoster(companyId: string, clientId?: string | null, forceRefresh = false) {
  return apiJson<{ success: boolean; totalFound: number; contactsSaved: number; skipped?: boolean; reason?: string }>(
    '/api/people/roster',
    {
      method: 'POST',
      body: JSON.stringify({ companyId, clientId: clientId || null, forceRefresh })
    }
  );
}

export async function enrichSinglePerson(personId: string, clientId?: string | null) {
  return apiJson<{ success: boolean; person: Person }>(`/api/people/${personId}/enrich`, {
    method: 'POST',
    body: JSON.stringify({ clientId: clientId || null })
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
  let q = supabase
    .from('clients')
    .select('id, monitored_people_count, monitored_companies_count, monitored_people_last_synced_at');
  if (clientId) q = q.eq('id', clientId);
  const { data } = await q.order('created_at', { ascending: true }).limit(1).maybeSingle();
  return {
    count: data?.monitored_people_count ?? 0,
    companyCount: data?.monitored_companies_count ?? 0,
    lastRefreshedAt: data?.monitored_people_last_synced_at || new Date().toISOString()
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

export async function fetchDailyRadarRuns() {
  return apiJson<{ runs: any[] }>('/api/daily-radar/runs');
}
