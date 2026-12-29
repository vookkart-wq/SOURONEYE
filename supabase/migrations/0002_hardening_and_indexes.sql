-- ═══════════════════════════════════════════════════════════════════════════
-- SOURONEYE V2 — Migration 0002: Security Hardening, NULL-Client Guards & Scale Indexes
-- Idempotent: safe to run multiple times in Supabase SQL Editor.
-- ═══════════════════════════════════════════════════════════════════════════

-- ── 1. Scale Indexes ────────────────────────────────────────────────────────
CREATE INDEX IF NOT EXISTS idx_master_jobs_status_posted
  ON public.master_jobs (status, posted_date DESC);

CREATE INDEX IF NOT EXISTS idx_master_jobs_company_status_posted
  ON public.master_jobs (company_id, status, posted_date DESC);

CREATE INDEX IF NOT EXISTS idx_master_jobs_employment_type
  ON public.master_jobs (employment_type);

CREATE INDEX IF NOT EXISTS idx_credit_ledger_provider_created
  ON public.api_credit_ledger (provider, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_credit_ledger_person_id
  ON public.api_credit_ledger (person_id);

CREATE INDEX IF NOT EXISTS idx_background_jobs_type_status
  ON public.background_jobs (job_type, status);

CREATE INDEX IF NOT EXISTS idx_background_jobs_running_locked
  ON public.background_jobs (status, locked_at)
  WHERE status = 'running';

CREATE INDEX IF NOT EXISTS idx_radar_sweep_runs_status_started
  ON public.radar_sweep_runs (status, started_at DESC);

-- ── 2. Preserve Billing Audit Trail on Client Delete & Check Constraints ────
ALTER TABLE public.api_credit_ledger
  DROP CONSTRAINT IF EXISTS api_credit_ledger_client_id_fkey;

ALTER TABLE public.api_credit_ledger
  ADD CONSTRAINT api_credit_ledger_client_id_fkey
  FOREIGN KEY (client_id) REFERENCES public.clients(id) ON DELETE SET NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'client_unlocked_people_cost_credits_nonneg'
  ) THEN
    ALTER TABLE public.client_unlocked_people
      ADD CONSTRAINT client_unlocked_people_cost_credits_nonneg CHECK (cost_credits >= 0);
  END IF;
END $$;

-- ── 3. Tighten RLS Policies (Role-Restricted Writes) ────────────────────────
DROP POLICY IF EXISTS "clients_update_own" ON public.clients;
CREATE POLICY "clients_update_own" ON public.clients
  FOR UPDATE TO authenticated
  USING (
    id = app_current_client_id()
    AND EXISTS (
      SELECT 1 FROM public.client_users cu
      WHERE cu.auth_user_id = auth.uid()
        AND cu.status = 'active'
        AND cu.role IN ('agency_admin', 'super_admin')
    )
  )
  WITH CHECK (id = app_current_client_id());

DROP POLICY IF EXISTS "client_tams_tenant" ON public.client_tams;
DROP POLICY IF EXISTS "client_tams_select" ON public.client_tams;
CREATE POLICY "client_tams_select" ON public.client_tams
  FOR SELECT TO authenticated
  USING (app_is_super_admin() OR client_id = app_current_client_id());

DROP POLICY IF EXISTS "client_tams_manage" ON public.client_tams;
CREATE POLICY "client_tams_manage" ON public.client_tams
  FOR ALL TO authenticated
  USING (
    app_is_super_admin()
    OR (
      client_id = app_current_client_id()
      AND EXISTS (
        SELECT 1 FROM public.client_users cu
        WHERE cu.auth_user_id = auth.uid()
          AND cu.status = 'active'
          AND cu.role = 'agency_admin'
      )
    )
  )
  WITH CHECK (
    app_is_super_admin()
    OR (
      client_id = app_current_client_id()
      AND EXISTS (
        SELECT 1 FROM public.client_users cu
        WHERE cu.auth_user_id = auth.uid()
          AND cu.status = 'active'
          AND cu.role = 'agency_admin'
      )
    )
  );

-- ── 4. Close NULL client_id Fallback in All 6 SECURITY DEFINER RPCs ─────────
CREATE OR REPLACE FUNCTION public.get_radar_metrics(p_client_id UUID DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_is_super BOOLEAN := app_is_super_admin();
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

  v_client_id := CASE WHEN v_is_super THEN p_client_id ELSE app_current_client_id() END;

  IF NOT v_is_super AND v_client_id IS NULL THEN
    RETURN jsonb_build_object(
      'totalMasterCompanies', 0,
      'clientTamCompanies', 0,
      'activePoolCompanies', 0,
      'pendingEnrichmentCompanies', 0,
      'blacklistedCompanies', 0,
      'jobsToday', 0,
      'jobsWeek', 0,
      'jobsMonth', 0,
      'jobsOlder', 0,
      'totalJobs', 0
    );
  END IF;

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
  v_is_super BOOLEAN := app_is_super_admin();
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

  v_client_id := CASE WHEN v_is_super THEN p_client_id ELSE app_current_client_id() END;

  IF NOT v_is_super AND v_client_id IS NULL THEN
    RETURN jsonb_build_object('today', 0, 'week', 0, 'month', 0, 'older', 0, 'all', 0);
  END IF;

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

  RETURN jsonb_build_object('today', v_today, 'week', v_week, 'month', v_month, 'older', v_older, 'all', v_all);
END;
$$;

CREATE OR REPLACE FUNCTION public.get_job_facet_counts(
  p_client_id UUID DEFAULT NULL,
  p_search TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_is_super BOOLEAN := app_is_super_admin();
  v_client_id UUID;
BEGIN
  IF NOT app_is_authenticated() THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;

  v_client_id := CASE WHEN v_is_super THEN p_client_id ELSE app_current_client_id() END;

  IF NOT v_is_super AND v_client_id IS NULL THEN
    RETURN jsonb_build_object(
      'workplace_type', '{}'::jsonb,
      'seniority_level', '{}'::jsonb,
      'employment_type', '{}'::jsonb,
      'department', '{}'::jsonb,
      'country_region', '{}'::jsonb
    );
  END IF;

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
  v_is_super BOOLEAN := app_is_super_admin();
  v_client_id UUID;
BEGIN
  IF NOT app_is_authenticated() THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;

  v_client_id := CASE WHEN v_is_super THEN p_client_id ELSE app_current_client_id() END;

  IF NOT v_is_super AND v_client_id IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  WITH ranked AS (
    SELECT c.*, COUNT(j.id)::BIGINT AS active_job_count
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
  v_is_super BOOLEAN := app_is_super_admin();
  v_client_id UUID;
  result JSONB;
BEGIN
  IF NOT app_is_authenticated() THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;

  v_client_id := CASE WHEN v_is_super THEN p_client_id ELSE app_current_client_id() END;

  IF NOT v_is_super AND v_client_id IS NULL THEN
    RETURN jsonb_build_object('totalPeople', 0, 'verifiedEmails', 0, 'leadershipCount', 0, 'engineeringCount', 0);
  END IF;

  IF v_client_id IS NOT NULL THEN
    SELECT jsonb_build_object(
      'totalPeople', (SELECT COUNT(*) FROM people p JOIN client_tams ct ON p.company_id = ct.company_id WHERE ct.client_id = v_client_id),
      'verifiedEmails', (SELECT COUNT(*) FROM people p JOIN client_tams ct ON p.company_id = ct.company_id WHERE ct.client_id = v_client_id AND p.work_email IS NOT NULL),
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
  v_is_super BOOLEAN := app_is_super_admin();
  v_client_id UUID;
BEGIN
  IF NOT app_is_authenticated() THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;

  v_client_id := CASE WHEN v_is_super THEN p_client_id ELSE app_current_client_id() END;

  IF NOT v_is_super AND v_client_id IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    cup.id, cup.client_id, cup.person_id, cup.stage, cup.notes, cup.cost_credits,
    cup.source, cup.unlocked_at, cup.updated_at, p.full_name, p.first_name, p.last_name,
    p.title, p.department, p.seniority, p.phone, p.work_email, p.email_status,
    p.linkedin_url, c.id AS company_id, c.name AS company_name, c.domain AS company_domain,
    c.logo_url AS company_logo, TRUE AS in_pipeline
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
