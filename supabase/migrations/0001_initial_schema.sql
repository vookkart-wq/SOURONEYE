-- ═══════════════════════════════════════════════════════════════════════════
-- SOURONEYE V2 — Consolidated Production Schema, RLS & RPCs
-- Target: Fresh Supabase PostgreSQL instance
-- Safe to re-run (idempotent where possible).
-- ═══════════════════════════════════════════════════════════════════════════

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ── 1. Core Tenant & User Tables ────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.clients (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  slug TEXT UNIQUE NOT NULL,
  ai_provider TEXT,
  ai_api_key TEXT,
  ai_model TEXT,
  ai_settings JSONB NOT NULL DEFAULT '{}'::jsonb,
  monitored_people_count INTEGER NOT NULL DEFAULT 0,
  monitored_companies_count INTEGER NOT NULL DEFAULT 0,
  monitored_people_last_synced_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.client_users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id UUID REFERENCES public.clients(id) ON DELETE CASCADE,
  auth_user_id UUID UNIQUE,
  email TEXT NOT NULL,
  full_name TEXT,
  role TEXT NOT NULL CHECK (role IN ('super_admin', 'agency_admin', 'recruiter', 'hiring_manager')),
  status TEXT NOT NULL DEFAULT 'invited' CHECK (status IN ('invited', 'active', 'disabled')),
  avatar_url TEXT,
  invite_token TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_client_users_email_lower ON public.client_users (lower(email));
CREATE INDEX IF NOT EXISTS idx_client_users_client_id ON public.client_users (client_id);
CREATE INDEX IF NOT EXISTS idx_client_users_auth_user_id ON public.client_users (auth_user_id);

-- ── 2. Shared Intelligence Pool (Server-Write Only) ─────────────────────────

CREATE TABLE IF NOT EXISTS public.master_companies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  domain TEXT,
  linkedin_url TEXT UNIQUE NOT NULL,
  linkedin_company_id TEXT,
  employee_range TEXT,
  industry TEXT,
  headquarters TEXT,
  description TEXT,
  logo_url TEXT,
  status TEXT NOT NULL DEFAULT 'pending_enrichment'
    CHECK (status IN ('pending_enrichment', 'enriching', 'active_pool', 'failed', 'blacklisted')),
  error_message TEXT,
  linkedin_headcount INTEGER,
  contacts_count INTEGER NOT NULL DEFAULT 0,
  contacts_scanned_at TIMESTAMPTZ,
  last_scanned_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_master_companies_domain ON public.master_companies (lower(domain));
CREATE INDEX IF NOT EXISTS idx_master_companies_linkedin_id ON public.master_companies (linkedin_company_id);
CREATE INDEX IF NOT EXISTS idx_master_companies_status_id ON public.master_companies (status, id);
CREATE INDEX IF NOT EXISTS idx_master_companies_last_scanned ON public.master_companies (last_scanned_at);

CREATE TABLE IF NOT EXISTS public.client_tams (
  client_id UUID NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  company_id UUID NOT NULL REFERENCES public.master_companies(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (client_id, company_id)
);

CREATE INDEX IF NOT EXISTS idx_client_tams_client_id ON public.client_tams (client_id);
CREATE INDEX IF NOT EXISTS idx_client_tams_company_id ON public.client_tams (company_id);

CREATE TABLE IF NOT EXISTS public.master_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.master_companies(id) ON DELETE CASCADE,
  linkedin_job_id TEXT UNIQUE NOT NULL,
  title TEXT NOT NULL,
  company_name TEXT,
  location TEXT,
  workplace_type TEXT,
  seniority_level TEXT,
  employment_type TEXT,
  department TEXT,
  country_region TEXT,
  min_years_experience INTEGER,
  job_function TEXT,
  industries TEXT,
  posted_date TIMESTAMPTZ NOT NULL,
  posted_date_relative TEXT,
  job_url TEXT NOT NULL,
  description TEXT,
  criteria JSONB,
  applicants TEXT,
  job_poster JSONB,
  jev_classified_at TIMESTAMPTZ,
  jev_raw JSONB,
  ai_target_contacts JSONB,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'CLOSED')),
  closed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_master_jobs_company_posted ON public.master_jobs (company_id, posted_date DESC);
CREATE INDEX IF NOT EXISTS idx_master_jobs_posted_date ON public.master_jobs (posted_date DESC);
CREATE INDEX IF NOT EXISTS idx_master_jobs_workplace ON public.master_jobs (workplace_type);
CREATE INDEX IF NOT EXISTS idx_master_jobs_seniority ON public.master_jobs (seniority_level);
CREATE INDEX IF NOT EXISTS idx_master_jobs_department ON public.master_jobs (department);
CREATE INDEX IF NOT EXISTS idx_master_jobs_region ON public.master_jobs (country_region);
CREATE INDEX IF NOT EXISTS idx_master_jobs_unclassified ON public.master_jobs (created_at DESC) WHERE jev_classified_at IS NULL;

CREATE TABLE IF NOT EXISTS public.people (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.master_companies(id) ON DELETE CASCADE,
  full_name TEXT NOT NULL,
  first_name TEXT,
  last_name TEXT,
  title TEXT,
  standardized_title TEXT,
  department TEXT,
  seniority TEXT,
  location TEXT,
  has_mobile BOOLEAN NOT NULL DEFAULT false,
  phone TEXT,
  leadocean_id TEXT,
  ai_ark_id TEXT,
  linkedin_url TEXT,
  work_email TEXT,
  email_status TEXT,
  raw_data JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_people_company_id ON public.people (company_id);
CREATE INDEX IF NOT EXISTS idx_people_linkedin_url ON public.people (linkedin_url);
CREATE INDEX IF NOT EXISTS idx_people_leadocean_id ON public.people (leadocean_id);
CREATE INDEX IF NOT EXISTS idx_people_work_email ON public.people (work_email);
CREATE INDEX IF NOT EXISTS idx_people_department ON public.people (department);
CREATE INDEX IF NOT EXISTS idx_people_seniority ON public.people (seniority);

-- ── 3. Per-Tenant CRM, Logs, Relevance, Ledger, Exports ─────────────────────

CREATE TABLE IF NOT EXISTS public.client_unlocked_people (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id UUID NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  person_id UUID NOT NULL REFERENCES public.people(id) ON DELETE CASCADE,
  unlocked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  source TEXT NOT NULL DEFAULT 'waterfall',
  cost_credits INTEGER NOT NULL DEFAULT 0,
  stage TEXT NOT NULL DEFAULT 'new_lead'
    CHECK (stage IN ('new_lead', 'contacted', 'responded', 'meeting', 'negotiation', 'won', 'archived')),
  notes TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (client_id, person_id)
);

CREATE INDEX IF NOT EXISTS idx_client_unlocked_client_stage ON public.client_unlocked_people (client_id, stage);
CREATE INDEX IF NOT EXISTS idx_client_unlocked_person_id ON public.client_unlocked_people (person_id);

CREATE TABLE IF NOT EXISTS public.api_credit_ledger (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id UUID REFERENCES public.clients(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  operation TEXT NOT NULL,
  credits_used NUMERIC NOT NULL DEFAULT 1 CHECK (credits_used >= 0),
  cost_usd NUMERIC NOT NULL DEFAULT 0 CHECK (cost_usd >= 0),
  target_name TEXT,
  target_email TEXT,
  target_domain TEXT,
  person_id UUID REFERENCES public.people(id) ON DELETE SET NULL,
  company_id UUID REFERENCES public.master_companies(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'success',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_credit_ledger_client_created ON public.api_credit_ledger (client_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_credit_ledger_company_id ON public.api_credit_ledger (company_id);

CREATE TABLE IF NOT EXISTS public.outreach_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id UUID REFERENCES public.clients(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  first_name TEXT NOT NULL DEFAULT '',
  last_name TEXT NOT NULL DEFAULT '',
  person_linkedin_url TEXT NOT NULL DEFAULT '',
  company_name TEXT NOT NULL DEFAULT '',
  company_domain TEXT NOT NULL DEFAULT '',
  company_linkedin_url TEXT NOT NULL DEFAULT '',
  work_email TEXT NOT NULL DEFAULT '',
  hook1 TEXT NOT NULL DEFAULT '',
  hook2 TEXT NOT NULL DEFAULT '',
  hook3 TEXT NOT NULL DEFAULT '',
  hook4 TEXT NOT NULL DEFAULT '',
  job_title TEXT DEFAULT '',
  job_id UUID REFERENCES public.master_jobs(id) ON DELETE SET NULL,
  person_id UUID REFERENCES public.people(id) ON DELETE SET NULL,
  seniority TEXT DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_outreach_logs_client_date ON public.outreach_logs (client_id, date DESC);

CREATE TABLE IF NOT EXISTS public.client_job_relevance (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id UUID NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  job_id UUID NOT NULL REFERENCES public.master_jobs(id) ON DELETE CASCADE,
  relevance_score NUMERIC,
  status TEXT DEFAULT 'relevant',
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (client_id, job_id)
);

CREATE INDEX IF NOT EXISTS idx_client_job_relevance_client ON public.client_job_relevance (client_id);

CREATE TABLE IF NOT EXISTS public.client_exports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id UUID REFERENCES public.clients(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  export_type TEXT NOT NULL DEFAULT 'jobs_csv',
  status TEXT NOT NULL DEFAULT 'processing' CHECK (status IN ('processing', 'completed', 'failed')),
  row_count INTEGER NOT NULL DEFAULT 0,
  csv_content TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_client_exports_client_created ON public.client_exports (client_id, created_at DESC);

-- ── 4. System Settings, Persistent Job Queue & Sweep Checkpoints ────────────

CREATE TABLE IF NOT EXISTS public.system_settings (
  key TEXT PRIMARY KEY,
  value JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by UUID
);

CREATE TABLE IF NOT EXISTS public.background_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_type TEXT NOT NULL CHECK (job_type IN (
    'tam_ingest',
    'company_enrich',
    'radar_sweep_batch',
    'job_hydrate_classify',
    'roster_enrich',
    'export_csv'
  )),
  client_id UUID REFERENCES public.clients(id) ON DELETE CASCADE,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'completed', 'failed')),
  priority INTEGER NOT NULL DEFAULT 5,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  run_after TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  locked_by TEXT,
  locked_at TIMESTAMPTZ,
  progress JSONB NOT NULL DEFAULT '{}'::jsonb,
  result JSONB,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_background_jobs_claim
  ON public.background_jobs (status, priority, run_after, created_at)
  WHERE status = 'queued';
CREATE INDEX IF NOT EXISTS idx_background_jobs_client ON public.background_jobs (client_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.radar_sweep_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  trigger_source TEXT NOT NULL DEFAULT 'scheduled',
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'completed', 'failed', 'cancelled')),
  total_companies INTEGER NOT NULL DEFAULT 0,
  batches_total INTEGER NOT NULL DEFAULT 0,
  batches_done INTEGER NOT NULL DEFAULT 0,
  new_jobs_found INTEGER NOT NULL DEFAULT 0,
  errors_count INTEGER NOT NULL DEFAULT 0,
  cursor_last_id UUID,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ,
  summary JSONB NOT NULL DEFAULT '{}'::jsonb
);

-- ── 5. Auth & Tenant Helper Functions ───────────────────────────────────────

CREATE OR REPLACE FUNCTION public.app_user_context()
RETURNS TABLE (app_client_id UUID, app_role TEXT)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT cu.client_id, cu.role
  FROM public.client_users cu
  WHERE cu.auth_user_id = auth.uid()
    AND cu.status = 'active'
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.app_current_client_id()
RETURNS UUID
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT app_client_id FROM public.app_user_context() LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.app_is_super_admin()
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.app_user_context() WHERE app_role = 'super_admin'
  );
$$;

CREATE OR REPLACE FUNCTION public.app_is_authenticated()
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.client_users
    WHERE auth_user_id = auth.uid()
      AND status = 'active'
  );
$$;

-- ── 6. Strict Row Level Security (Zero Direct Shared-Pool/Ledger Writes) ────

ALTER TABLE public.clients ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.client_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.master_companies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.client_tams ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.master_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.people ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.client_unlocked_people ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.api_credit_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.outreach_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.client_job_relevance ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.client_exports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.system_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.background_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.radar_sweep_runs ENABLE ROW LEVEL SECURITY;

-- Shared pools: strictly READ-ONLY for active users; writes happen ONLY via server service_role
DROP POLICY IF EXISTS "shared_read_companies" ON public.master_companies;
CREATE POLICY "shared_read_companies" ON public.master_companies
  FOR SELECT TO authenticated USING (app_is_authenticated());

DROP POLICY IF EXISTS "shared_read_jobs" ON public.master_jobs;
CREATE POLICY "shared_read_jobs" ON public.master_jobs
  FOR SELECT TO authenticated USING (app_is_authenticated());

DROP POLICY IF EXISTS "shared_read_people" ON public.people;
CREATE POLICY "shared_read_people" ON public.people
  FOR SELECT TO authenticated USING (app_is_authenticated());

-- Clients: super_admin all, tenants read/update own workspace
DROP POLICY IF EXISTS "clients_select" ON public.clients;
CREATE POLICY "clients_select" ON public.clients
  FOR SELECT TO authenticated USING (app_is_super_admin() OR id = app_current_client_id());

DROP POLICY IF EXISTS "clients_update_own" ON public.clients;
CREATE POLICY "clients_update_own" ON public.clients
  FOR UPDATE TO authenticated
  USING (id = app_current_client_id())
  WITH CHECK (id = app_current_client_id());

DROP POLICY IF EXISTS "clients_super_admin_all" ON public.clients;
CREATE POLICY "clients_super_admin_all" ON public.clients
  FOR ALL TO authenticated
  USING (app_is_super_admin())
  WITH CHECK (app_is_super_admin());

-- Client Users: super_admin manages, team views own workspace
DROP POLICY IF EXISTS "client_users_select" ON public.client_users;
CREATE POLICY "client_users_select" ON public.client_users
  FOR SELECT TO authenticated
  USING (app_is_super_admin() OR auth_user_id = auth.uid() OR client_id = app_current_client_id());

DROP POLICY IF EXISTS "client_users_super_admin_all" ON public.client_users;
CREATE POLICY "client_users_super_admin_all" ON public.client_users
  FOR ALL TO authenticated
  USING (app_is_super_admin())
  WITH CHECK (app_is_super_admin());

-- Tenant-scoped tables
DROP POLICY IF EXISTS "client_tams_tenant" ON public.client_tams;
CREATE POLICY "client_tams_tenant" ON public.client_tams
  FOR ALL TO authenticated
  USING (app_is_super_admin() OR client_id = app_current_client_id())
  WITH CHECK (app_is_super_admin() OR client_id = app_current_client_id());

DROP POLICY IF EXISTS "client_unlocked_people_tenant" ON public.client_unlocked_people;
CREATE POLICY "client_unlocked_people_tenant" ON public.client_unlocked_people
  FOR ALL TO authenticated
  USING (app_is_super_admin() OR client_id = app_current_client_id())
  WITH CHECK (app_is_super_admin() OR client_id = app_current_client_id());

DROP POLICY IF EXISTS "outreach_logs_tenant" ON public.outreach_logs;
CREATE POLICY "outreach_logs_tenant" ON public.outreach_logs
  FOR ALL TO authenticated
  USING (app_is_super_admin() OR client_id = app_current_client_id())
  WITH CHECK (app_is_super_admin() OR client_id = app_current_client_id());

DROP POLICY IF EXISTS "client_job_relevance_tenant" ON public.client_job_relevance;
CREATE POLICY "client_job_relevance_tenant" ON public.client_job_relevance
  FOR ALL TO authenticated
  USING (app_is_super_admin() OR client_id = app_current_client_id())
  WITH CHECK (app_is_super_admin() OR client_id = app_current_client_id());

DROP POLICY IF EXISTS "client_exports_tenant" ON public.client_exports;
CREATE POLICY "client_exports_tenant" ON public.client_exports
  FOR ALL TO authenticated
  USING (app_is_super_admin() OR client_id = app_current_client_id())
  WITH CHECK (app_is_super_admin() OR client_id = app_current_client_id());

-- Credit ledger: READ-ONLY for super_admin / own client; inserts strictly server-side via service_role
DROP POLICY IF EXISTS "api_credit_ledger_select" ON public.api_credit_ledger;
CREATE POLICY "api_credit_ledger_select" ON public.api_credit_ledger
  FOR SELECT TO authenticated
  USING (app_is_super_admin() OR client_id = app_current_client_id());

-- System & Worker tables: super_admin read only; writes via service_role
DROP POLICY IF EXISTS "system_settings_super_admin" ON public.system_settings;
CREATE POLICY "system_settings_super_admin" ON public.system_settings
  FOR ALL TO authenticated
  USING (app_is_super_admin())
  WITH CHECK (app_is_super_admin());

DROP POLICY IF EXISTS "background_jobs_select" ON public.background_jobs;
CREATE POLICY "background_jobs_select" ON public.background_jobs
  FOR SELECT TO authenticated
  USING (app_is_super_admin() OR client_id = app_current_client_id());

DROP POLICY IF EXISTS "radar_sweep_runs_super_admin" ON public.radar_sweep_runs;
CREATE POLICY "radar_sweep_runs_super_admin" ON public.radar_sweep_runs
  FOR SELECT TO authenticated
  USING (app_is_super_admin());

-- ── 7. RPC Functions (Tenant-Safe & High-Speed) ─────────────────────────────

CREATE OR REPLACE FUNCTION public.get_radar_metrics(p_client_id UUID DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_client_id UUID;
  now_ts TIMESTAMPTZ := NOW();
  d24h TIMESTAMPTZ := now_ts - INTERVAL '24 hours';
  d7d TIMESTAMPTZ := now_ts - INTERVAL '7 days';
  d30d TIMESTAMPTZ := now_ts - INTERVAL '30 days';
  result JSONB;
BEGIN
  IF NOT app_is_authenticated() THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;

  v_client_id := CASE
    WHEN app_is_super_admin() THEN p_client_id
    ELSE app_current_client_id()
  END;

  IF v_client_id IS NOT NULL THEN
    SELECT jsonb_build_object(
      'totalMasterCompanies', (SELECT COUNT(*) FROM master_companies WHERE status != 'blacklisted'),
      'clientTamCompanies', (SELECT COUNT(*) FROM client_tams ct JOIN master_companies c ON ct.company_id = c.id WHERE ct.client_id = v_client_id AND c.status != 'blacklisted'),
      'activePoolCompanies', (SELECT COUNT(*) FROM master_companies c JOIN client_tams ct ON c.id = ct.company_id WHERE ct.client_id = v_client_id AND c.status = 'active_pool'),
      'pendingEnrichmentCompanies', (SELECT COUNT(*) FROM master_companies c JOIN client_tams ct ON c.id = ct.company_id WHERE ct.client_id = v_client_id AND c.status = 'pending_enrichment'),
      'blacklistedCompanies', (SELECT COUNT(*) FROM master_companies c JOIN client_tams ct ON c.id = ct.company_id WHERE ct.client_id = v_client_id AND c.status = 'blacklisted'),
      'jobsToday', (SELECT COUNT(*) FROM master_jobs j JOIN client_tams ct ON j.company_id = ct.company_id WHERE ct.client_id = v_client_id AND j.status = 'ACTIVE' AND j.posted_date >= d24h),
      'jobsWeek', (SELECT COUNT(*) FROM master_jobs j JOIN client_tams ct ON j.company_id = ct.company_id WHERE ct.client_id = v_client_id AND j.status = 'ACTIVE' AND j.posted_date >= d7d AND j.posted_date < d24h),
      'jobsMonth', (SELECT COUNT(*) FROM master_jobs j JOIN client_tams ct ON j.company_id = ct.company_id WHERE ct.client_id = v_client_id AND j.status = 'ACTIVE' AND j.posted_date >= d30d AND j.posted_date < d7d),
      'jobsOlder', (SELECT COUNT(*) FROM master_jobs j JOIN client_tams ct ON j.company_id = ct.company_id WHERE ct.client_id = v_client_id AND j.status = 'ACTIVE' AND j.posted_date < d30d),
      'totalJobs', (SELECT COUNT(*) FROM master_jobs j JOIN client_tams ct ON j.company_id = ct.company_id WHERE ct.client_id = v_client_id AND j.status = 'ACTIVE')
    ) INTO result;
  ELSE
    SELECT jsonb_build_object(
      'totalMasterCompanies', (SELECT COUNT(*) FROM master_companies WHERE status != 'blacklisted'),
      'clientTamCompanies', 0,
      'activePoolCompanies', (SELECT COUNT(*) FROM master_companies WHERE status = 'active_pool'),
      'pendingEnrichmentCompanies', (SELECT COUNT(*) FROM master_companies WHERE status = 'pending_enrichment'),
      'blacklistedCompanies', (SELECT COUNT(*) FROM master_companies WHERE status = 'blacklisted'),
      'jobsToday', (SELECT COUNT(*) FROM master_jobs WHERE status = 'ACTIVE' AND posted_date >= d24h),
      'jobsWeek', (SELECT COUNT(*) FROM master_jobs WHERE status = 'ACTIVE' AND posted_date >= d7d AND posted_date < d24h),
      'jobsMonth', (SELECT COUNT(*) FROM master_jobs WHERE status = 'ACTIVE' AND posted_date >= d30d AND posted_date < d7d),
      'jobsOlder', (SELECT COUNT(*) FROM master_jobs WHERE status = 'ACTIVE' AND posted_date < d30d),
      'totalJobs', (SELECT COUNT(*) FROM master_jobs WHERE status = 'ACTIVE')
    ) INTO result;
  END IF;

  RETURN result;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_filtered_radar_bucket_counts(
  p_client_id UUID DEFAULT NULL,
  p_search TEXT DEFAULT NULL,
  p_workplace_types TEXT[] DEFAULT NULL,
  p_seniority_levels TEXT[] DEFAULT NULL,
  p_employment_types TEXT[] DEFAULT NULL,
  p_departments TEXT[] DEFAULT NULL,
  p_country_regions TEXT[] DEFAULT NULL,
  p_location_query TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_client_id UUID;
  now_ts TIMESTAMPTZ := NOW();
  d24h TIMESTAMPTZ := now_ts - INTERVAL '24 hours';
  d7d TIMESTAMPTZ := now_ts - INTERVAL '7 days';
  d30d TIMESTAMPTZ := now_ts - INTERVAL '30 days';
  v_today BIGINT := 0;
  v_week BIGINT := 0;
  v_month BIGINT := 0;
  v_older BIGINT := 0;
  v_all BIGINT := 0;
BEGIN
  IF NOT app_is_authenticated() THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;

  v_client_id := CASE
    WHEN app_is_super_admin() THEN p_client_id
    ELSE app_current_client_id()
  END;

  SELECT
    COUNT(*) FILTER (WHERE j.posted_date >= d24h),
    COUNT(*) FILTER (WHERE j.posted_date >= d7d AND j.posted_date < d24h),
    COUNT(*) FILTER (WHERE j.posted_date >= d30d AND j.posted_date < d7d),
    COUNT(*) FILTER (WHERE j.posted_date < d30d),
    COUNT(*)
  INTO v_today, v_week, v_month, v_older, v_all
  FROM master_jobs j
  WHERE j.status = 'ACTIVE'
    AND (v_client_id IS NULL OR EXISTS (
      SELECT 1 FROM client_tams ct WHERE ct.company_id = j.company_id AND ct.client_id = v_client_id
    ))
    AND (p_search IS NULL OR j.title ILIKE '%' || p_search || '%' OR j.company_name ILIKE '%' || p_search || '%' OR j.location ILIKE '%' || p_search || '%')
    AND (p_workplace_types IS NULL OR j.workplace_type = ANY(p_workplace_types))
    AND (p_seniority_levels IS NULL OR j.seniority_level = ANY(p_seniority_levels))
    AND (p_employment_types IS NULL OR j.employment_type = ANY(p_employment_types))
    AND (p_departments IS NULL OR j.department = ANY(p_departments))
    AND (p_country_regions IS NULL OR j.country_region = ANY(p_country_regions))
    AND (p_location_query IS NULL OR j.location ILIKE '%' || p_location_query || '%');

  RETURN jsonb_build_object(
    'today', v_today,
    'week', v_week,
    'month', v_month,
    'older', v_older,
    'all', v_all
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.get_job_facet_counts(
  p_client_id UUID DEFAULT NULL,
  p_search TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_client_id UUID;
BEGIN
  IF NOT app_is_authenticated() THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;

  v_client_id := CASE
    WHEN app_is_super_admin() THEN p_client_id
    ELSE app_current_client_id()
  END;

  RETURN jsonb_build_object(
    'workplace_type', COALESCE((
      SELECT jsonb_object_agg(k, cnt) FROM (
        SELECT j.workplace_type AS k, COUNT(*) AS cnt
        FROM master_jobs j
        WHERE j.status = 'ACTIVE' AND j.workplace_type IS NOT NULL
          AND (v_client_id IS NULL OR EXISTS (SELECT 1 FROM client_tams ct WHERE ct.company_id = j.company_id AND ct.client_id = v_client_id))
          AND (p_search IS NULL OR j.title ILIKE '%' || p_search || '%' OR j.company_name ILIKE '%' || p_search || '%' OR j.location ILIKE '%' || p_search || '%')
        GROUP BY j.workplace_type
      ) t
    ), '{}'::jsonb),
    'seniority_level', COALESCE((
      SELECT jsonb_object_agg(k, cnt) FROM (
        SELECT j.seniority_level AS k, COUNT(*) AS cnt
        FROM master_jobs j
        WHERE j.status = 'ACTIVE' AND j.seniority_level IS NOT NULL
          AND (v_client_id IS NULL OR EXISTS (SELECT 1 FROM client_tams ct WHERE ct.company_id = j.company_id AND ct.client_id = v_client_id))
          AND (p_search IS NULL OR j.title ILIKE '%' || p_search || '%' OR j.company_name ILIKE '%' || p_search || '%' OR j.location ILIKE '%' || p_search || '%')
        GROUP BY j.seniority_level
      ) t
    ), '{}'::jsonb),
    'employment_type', COALESCE((
      SELECT jsonb_object_agg(k, cnt) FROM (
        SELECT j.employment_type AS k, COUNT(*) AS cnt
        FROM master_jobs j
        WHERE j.status = 'ACTIVE' AND j.employment_type IS NOT NULL
          AND (v_client_id IS NULL OR EXISTS (SELECT 1 FROM client_tams ct WHERE ct.company_id = j.company_id AND ct.client_id = v_client_id))
          AND (p_search IS NULL OR j.title ILIKE '%' || p_search || '%' OR j.company_name ILIKE '%' || p_search || '%' OR j.location ILIKE '%' || p_search || '%')
        GROUP BY j.employment_type
      ) t
    ), '{}'::jsonb),
    'department', COALESCE((
      SELECT jsonb_object_agg(k, cnt) FROM (
        SELECT j.department AS k, COUNT(*) AS cnt
        FROM master_jobs j
        WHERE j.status = 'ACTIVE' AND j.department IS NOT NULL
          AND (v_client_id IS NULL OR EXISTS (SELECT 1 FROM client_tams ct WHERE ct.company_id = j.company_id AND ct.client_id = v_client_id))
          AND (p_search IS NULL OR j.title ILIKE '%' || p_search || '%' OR j.company_name ILIKE '%' || p_search || '%' OR j.location ILIKE '%' || p_search || '%')
        GROUP BY j.department
      ) t
    ), '{}'::jsonb),
    'country_region', COALESCE((
      SELECT jsonb_object_agg(k, cnt) FROM (
        SELECT j.country_region AS k, COUNT(*) AS cnt
        FROM master_jobs j
        WHERE j.status = 'ACTIVE' AND j.country_region IS NOT NULL
          AND (v_client_id IS NULL OR EXISTS (SELECT 1 FROM client_tams ct WHERE ct.company_id = j.company_id AND ct.client_id = v_client_id))
          AND (p_search IS NULL OR j.title ILIKE '%' || p_search || '%' OR j.company_name ILIKE '%' || p_search || '%' OR j.location ILIKE '%' || p_search || '%')
        GROUP BY j.country_region
      ) t
    ), '{}'::jsonb)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.get_top_hiring_companies(
  p_client_id UUID DEFAULT NULL,
  p_search TEXT DEFAULT NULL,
  p_limit INTEGER DEFAULT 25,
  p_offset INTEGER DEFAULT 0
)
RETURNS TABLE (
  id UUID,
  name TEXT,
  domain TEXT,
  logo_url TEXT,
  industry TEXT,
  employee_range TEXT,
  headquarters TEXT,
  linkedin_url TEXT,
  linkedin_company_id TEXT,
  linkedin_headcount INTEGER,
  description TEXT,
  status TEXT,
  error_message TEXT,
  last_scanned_at TIMESTAMPTZ,
  contacts_scanned_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ,
  job_count BIGINT,
  contacts_count INTEGER,
  total_count BIGINT
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_client_id UUID;
BEGIN
  IF NOT app_is_authenticated() THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;

  v_client_id := CASE
    WHEN app_is_super_admin() THEN p_client_id
    ELSE app_current_client_id()
  END;

  RETURN QUERY
  WITH ranked AS (
    SELECT
      c.*,
      COUNT(j.id)::BIGINT AS active_job_count
    FROM master_companies c
    JOIN master_jobs j ON j.company_id = c.id AND j.status = 'ACTIVE'
    WHERE c.status != 'blacklisted'
      AND (v_client_id IS NULL OR EXISTS (
        SELECT 1 FROM client_tams ct WHERE ct.company_id = c.id AND ct.client_id = v_client_id
      ))
      AND (p_search IS NULL OR c.name ILIKE '%' || p_search || '%' OR c.domain ILIKE '%' || p_search || '%' OR c.industry ILIKE '%' || p_search || '%')
    GROUP BY c.id
  )
  SELECT
    r.id, r.name, r.domain, r.logo_url, r.industry, r.employee_range,
    r.headquarters, r.linkedin_url, r.linkedin_company_id, r.linkedin_headcount,
    r.description, r.status, r.error_message, r.last_scanned_at, r.contacts_scanned_at,
    r.created_at, r.updated_at,
    r.active_job_count AS job_count,
    r.contacts_count,
    COUNT(*) OVER()::BIGINT AS total_count
  FROM ranked r
  ORDER BY r.active_job_count DESC, r.updated_at DESC
  LIMIT p_limit OFFSET p_offset;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_people_metrics(p_client_id UUID DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_client_id UUID;
  result JSONB;
BEGIN
  IF NOT app_is_authenticated() THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;

  v_client_id := CASE
    WHEN app_is_super_admin() THEN p_client_id
    ELSE app_current_client_id()
  END;

  IF v_client_id IS NOT NULL THEN
    SELECT jsonb_build_object(
      'totalPeople', (SELECT COUNT(*) FROM people p JOIN client_tams ct ON p.company_id = ct.company_id WHERE ct.client_id = v_client_id),
      'verifiedEmails', (SELECT COUNT(*) FROM client_unlocked_people WHERE client_id = v_client_id),
      'leadershipCount', (SELECT COUNT(*) FROM people p JOIN client_tams ct ON p.company_id = ct.company_id WHERE ct.client_id = v_client_id AND (p.seniority IN ('c_suite', 'vp', 'director', 'head', 'founder') OR p.department ILIKE '%leadership%' OR p.department ILIKE '%executive%')),
      'engineeringCount', (SELECT COUNT(*) FROM people p JOIN client_tams ct ON p.company_id = ct.company_id WHERE ct.client_id = v_client_id AND (p.department ILIKE '%engineering%' OR p.department ILIKE '%tech%' OR p.title ILIKE '%engineer%'))
    ) INTO result;
  ELSE
    SELECT jsonb_build_object(
      'totalPeople', (SELECT COUNT(*) FROM people),
      'verifiedEmails', (SELECT COUNT(*) FROM people WHERE work_email IS NOT NULL),
      'leadershipCount', (SELECT COUNT(*) FROM people WHERE seniority IN ('c_suite', 'vp', 'director', 'head', 'founder') OR department ILIKE '%leadership%' OR department ILIKE '%executive%'),
      'engineeringCount', (SELECT COUNT(*) FROM people WHERE department ILIKE '%engineering%' OR department ILIKE '%tech%' OR title ILIKE '%engineer%')
    ) INTO result;
  END IF;

  RETURN result;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_client_pipeline(
  p_client_id UUID DEFAULT NULL,
  p_search TEXT DEFAULT NULL
)
RETURNS TABLE (
  id UUID,
  client_id UUID,
  person_id UUID,
  stage TEXT,
  notes TEXT,
  cost_credits INTEGER,
  source TEXT,
  unlocked_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ,
  full_name TEXT,
  first_name TEXT,
  last_name TEXT,
  title TEXT,
  department TEXT,
  seniority TEXT,
  phone TEXT,
  work_email TEXT,
  email_status TEXT,
  linkedin_url TEXT,
  company_id UUID,
  company_name TEXT,
  company_domain TEXT,
  company_logo TEXT,
  in_pipeline BOOLEAN
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_client_id UUID;
BEGIN
  IF NOT app_is_authenticated() THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;

  v_client_id := CASE
    WHEN app_is_super_admin() THEN p_client_id
    ELSE app_current_client_id()
  END;

  RETURN QUERY
  SELECT
    cup.id,
    cup.client_id,
    cup.person_id,
    cup.stage,
    cup.notes,
    cup.cost_credits,
    cup.source,
    cup.unlocked_at,
    cup.updated_at,
    p.full_name,
    p.first_name,
    p.last_name,
    p.title,
    p.department,
    p.seniority,
    p.phone,
    p.work_email,
    p.email_status,
    p.linkedin_url,
    c.id AS company_id,
    c.name AS company_name,
    c.domain AS company_domain,
    c.logo_url AS company_logo,
    TRUE AS in_pipeline
  FROM client_unlocked_people cup
  JOIN people p ON p.id = cup.person_id
  LEFT JOIN master_companies c ON c.id = p.company_id
  WHERE (v_client_id IS NULL OR cup.client_id = v_client_id)
    AND (
      p_search IS NULL
      OR p.full_name ILIKE '%' || p_search || '%'
      OR p.title ILIKE '%' || p_search || '%'
      OR c.name ILIKE '%' || p_search || '%'
      OR p.work_email ILIKE '%' || p_search || '%'
    )
  ORDER BY cup.updated_at DESC;
END;
$$;

-- ── 8. Worker Lock & Queue Claim RPCs (service_role only) ───────────────────

CREATE OR REPLACE FUNCTION public.acquire_radar_scan_lock(
  p_worker_id TEXT,
  p_timeout_seconds INT DEFAULT 3600
)
RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  INSERT INTO public.system_settings (key, value, updated_at)
  VALUES ('radar_scan_lock', jsonb_build_object('locked_by', NULL, 'expires_at', NULL), NOW())
  ON CONFLICT (key) DO NOTHING;

  UPDATE public.system_settings
  SET value = jsonb_build_object(
        'locked_by', p_worker_id,
        'locked_at', NOW(),
        'expires_at', NOW() + (p_timeout_seconds || ' seconds')::interval
      ),
      updated_at = NOW()
  WHERE key = 'radar_scan_lock'
    AND (
      (value->>'expires_at') IS NULL
      OR (value->>'expires_at')::timestamptz < NOW()
      OR value->>'locked_by' = p_worker_id
    );

  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.release_radar_scan_lock(p_worker_id TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE public.system_settings
  SET value = jsonb_build_object('locked_by', NULL, 'locked_at', NULL, 'expires_at', NULL),
      updated_at = NOW()
  WHERE key = 'radar_scan_lock'
    AND (value->>'locked_by' = p_worker_id OR (value->>'expires_at')::timestamptz < NOW());

  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.claim_background_jobs(
  p_worker_id TEXT,
  p_job_types TEXT[] DEFAULT NULL,
  p_limit INT DEFAULT 10
)
RETURNS SETOF public.background_jobs
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  -- Recover stale running jobs locked > 15 minutes ago
  UPDATE public.background_jobs
  SET status = CASE WHEN attempts >= max_attempts THEN 'failed' ELSE 'queued' END,
      error_message = CASE WHEN attempts >= max_attempts THEN 'Worker lock timed out' ELSE error_message END,
      locked_by = NULL,
      locked_at = NULL,
      updated_at = NOW()
  WHERE status = 'running'
    AND locked_at < NOW() - INTERVAL '15 minutes';

  RETURN QUERY
  WITH picked AS (
    SELECT id
    FROM public.background_jobs
    WHERE status = 'queued'
      AND run_after <= NOW()
      AND (p_job_types IS NULL OR job_type = ANY(p_job_types))
    ORDER BY priority ASC, created_at ASC
    LIMIT p_limit
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.background_jobs bj
  SET status = 'running',
      locked_by = p_worker_id,
      locked_at = NOW(),
      attempts = bj.attempts + 1,
      updated_at = NOW()
  FROM picked
  WHERE bj.id = picked.id
  RETURNING bj.*;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.acquire_radar_scan_lock(TEXT, INT) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.release_radar_scan_lock(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.claim_background_jobs(TEXT, TEXT[], INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.acquire_radar_scan_lock(TEXT, INT) TO service_role;
GRANT EXECUTE ON FUNCTION public.release_radar_scan_lock(TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_background_jobs(TEXT, TEXT[], INT) TO service_role;

-- ── 9. Default Seed Data ────────────────────────────────────────────────────

INSERT INTO public.clients (name, slug)
VALUES ('Apex Search Partners', 'apex-search')
ON CONFLICT (slug) DO NOTHING;

INSERT INTO public.system_settings (key, value)
VALUES (
  'daily_radar_schedule',
  jsonb_build_object(
    'enabled', false,
    'intervalHours', 24,
    'status', 'idle',
    'lastRunAt', NULL,
    'nextRunAt', NULL
  )
)
ON CONFLICT (key) DO NOTHING;
