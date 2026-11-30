export type RadarBucket = 'today' | 'week' | 'month' | 'older' | 'all';

export type UserRole = 'super_admin' | 'agency_admin' | 'recruiter' | 'hiring_manager';

export type PipelineStage =
  | 'new_lead'
  | 'contacted'
  | 'responded'
  | 'meeting'
  | 'negotiation'
  | 'won'
  | 'archived';

export interface AuthUser {
  id: string;
  email: string;
  fullName: string;
  role: UserRole;
  clientId: string | null;
  clientName?: string;
  avatarUrl?: string;
}

export interface Client {
  id: string;
  name: string;
  slug: string;
  ai_provider?: string;
  ai_api_key?: string | null;
  ai_model?: string | null;
  ai_settings?: Record<string, any>;
  monitored_people_count?: number;
  monitored_companies_count?: number;
  monitored_people_last_synced_at?: string | null;
  created_at: string;
}

export interface MasterCompany {
  id: string;
  name: string;
  domain?: string | null;
  linkedin_url: string;
  linkedin_company_id?: string | null;
  employee_range?: string | null;
  industry?: string | null;
  headquarters?: string | null;
  description?: string | null;
  logo_url?: string | null;
  status: 'pending_enrichment' | 'enriching' | 'active_pool' | 'failed' | 'blacklisted';
  error_message?: string | null;
  linkedin_headcount?: number | null;
  contacts_count?: number;
  contacts_scanned_at?: string | null;
  last_scanned_at?: string | null;
  created_at: string;
  updated_at: string;
  job_count?: number;
}

export interface JobPoster {
  name: string;
  title?: string;
  profile_url?: string;
  photo_url?: string;
}

export interface AiTargetContact {
  person_id: string;
  name?: string;
  title: string;
  location?: string;
  role_tier: 'primary' | 'backup';
  rank: number;
  reason: string;
  confidence: 'high' | 'medium' | 'low';
  work_email?: string | null;
  phone?: string | null;
  linkedin_url?: string | null;
  is_enriched?: boolean;
  person?: Person;
}

export interface AiTargetContactsResult {
  primary: AiTargetContact | null;
  backups: AiTargetContact[];
  jd_signals_used: string[];
  notes?: string;
  analyzed_at: string;
  model_used?: string;
}

export interface MasterJob {
  id: string;
  company_id: string;
  company_name?: string;
  company_domain?: string;
  company_logo?: string;
  company_employee_range?: string;
  company_linkedin_headcount?: number;
  linkedin_job_id: string;
  title: string;
  location: string;
  posted_date: string;
  posted_date_relative?: string;
  job_url: string;
  description?: string;
  criteria?: Record<string, string>;
  seniority?: string;
  seniority_level?: string;
  employment_type?: string;
  workplace_type?: string;
  department?: string;
  country_region?: string;
  min_years_experience?: number;
  job_function?: string;
  industries?: string;
  applicants?: string;
  job_poster?: JobPoster;
  jev_classified_at?: string;
  jev_raw?: Record<string, any>;
  ai_target_contacts?: AiTargetContactsResult;
  status?: 'ACTIVE' | 'CLOSED';
  created_at: string;
}

export interface JobFacetCounts {
  workplace_type: Record<string, number>;
  seniority_level: Record<string, number>;
  employment_type: Record<string, number>;
  department: Record<string, number>;
  country_region: Record<string, number>;
}

export interface JobFilterState {
  workplaceTypes: string[];
  seniorityLevels: string[];
  employmentTypes: string[];
  departments: string[];
  countryRegions: string[];
  locationQuery: string;
}

export interface LinkedInPost {
  url: string;
  action?: string;
  authorName?: string;
  authorUrl?: string;
  authorHeadline?: string;
  authorAvatar?: string | null;
  text: string;
  reactions: string;
  comments: string;
  mediaImage?: string | null;
  mediaImages?: string[];
  isVideo?: boolean;
  timeAgo?: string;
  fetchedAt?: string;
}

export interface Person {
  id: string;
  company_id: string;
  company_name?: string;
  company_domain?: string;
  company_logo?: string;
  company_description?: string;
  company_headquarters?: string;
  company_employee_range?: string;
  company_industry?: string;
  company_linkedin_headcount?: number;
  company_linkedin_url?: string;
  full_name: string;
  first_name?: string;
  last_name?: string;
  title: string;
  standardized_title?: string;
  department?: string;
  seniority?: string;
  location?: string;
  has_mobile?: boolean;
  phone?: string;
  leadocean_id?: string;
  ai_ark_id?: string;
  linkedin_url?: string;
  work_email?: string;
  email_status?: string;
  linkedin_posts?: LinkedInPost[];
  raw_data?: any;
  created_at: string;
}

export type HiringContactType = 'Hiring Manager' | 'Recruitment' | 'Senior Decision-Maker' | 'Other';

export interface HiringTeamMember {
  person: Person;
  roleCategory: 'hiring_manager' | 'department_head' | 'talent_gatekeeper' | 'peer_influencer' | 'other';
  pitchAngle: string;
  rank?: number;
  contactType?: HiringContactType;
  score?: number;
  confidence?: 'High' | 'Medium' | 'Low';
  whyThisPerson?: string;
}

export interface RankedHiringTeamResult {
  members: HiringTeamMember[];
  finalRecommendation?: string;
}

export interface PipelineLead {
  id: string;
  client_id: string;
  person_id: string;
  stage: PipelineStage;
  notes: string;
  cost_credits: number;
  source: string;
  unlocked_at: string;
  updated_at: string;
  full_name: string;
  first_name?: string;
  last_name?: string;
  title?: string;
  department?: string;
  seniority?: string;
  phone?: string;
  work_email?: string;
  email_status?: string;
  linkedin_url?: string;
  company_id?: string;
  company_name?: string;
  company_domain?: string;
  company_logo?: string;
  in_pipeline?: boolean;
}

export interface BackgroundJobRecord {
  id: string;
  job_type: 'tam_ingest' | 'company_enrich' | 'radar_sweep_batch' | 'job_hydrate_classify' | 'roster_enrich' | 'export_csv';
  client_id: string | null;
  payload: Record<string, any>;
  status: 'queued' | 'running' | 'completed' | 'failed';
  priority: number;
  attempts: number;
  max_attempts: number;
  progress: Record<string, any>;
  result?: Record<string, any> | null;
  error_message?: string | null;
  created_at: string;
  updated_at: string;
}

export interface RadarMetrics {
  totalMasterCompanies: number;
  clientTamCompanies: number;
  activePoolCompanies: number;
  pendingEnrichmentCompanies: number;
  blacklistedCompanies: number;
  jobsToday: number;
  jobsWeek: number;
  jobsMonth: number;
  jobsOlder: number;
  totalJobs: number;
}

export interface RadarBucketCounts {
  today: number;
  week: number;
  month: number;
  older: number;
  all: number;
}
