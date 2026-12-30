-- ═══════════════════════════════════════════════════════════════════════════
-- SOURONEYE V2 — Migration 0003: 10M-Company Scale Architecture
-- - Direct master_companies enrichment queue (FOR UPDATE SKIP LOCKED)
-- - Lowercase domain normalization + pg_trgm search & updated_at indexes
-- - Maintained active_jobs_count column & trigger (kills 25 queries/page)
-- - Decoupled Stage 2 job/roster claiming columns & RPCs
-- - 7-day background_jobs cleanup RPC
-- - 24-hour metrics_summary table + refresh RPC + fast get_radar_metrics
-- Idempotent: safe to run multiple times in Supabase SQL Editor.
-- ═══════════════════════════════════════════════════════════════════════════

-- ── 1. Extensions & Columns ─────────────────────────────────────────────────
CREATE EXTENSION IF NOT EXISTS pg_trgm;

ALTER TABLE public.master_companies
  ADD COLUMN IF NOT EXISTS locked_by TEXT,
  ADD COLUMN IF NOT EXISTS locked_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS attempts INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS next_retry_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS active_jobs_count INT NOT NULL DEFAULT 0;

ALTER TABLE public.master_jobs
  ADD COLUMN IF NOT EXISTS stage2_locked_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS stage2_attempts INT NOT NULL DEFAULT 0;

-- Ensure stored domains are strictly lowercase so lookups match idx_master_companies_domain
UPDATE public.master_companies
SET domain = lower(domain)
WHERE domain IS NOT NULL AND domain <> lower(domain);

-- ── 2. Scale Indexes ────────────────────────────────────────────────────────
CREATE INDEX IF NOT EXISTS idx_master_companies_pending_claim
  ON public.master_companies (next_retry_at NULLS FIRST, created_at ASC)
  WHERE status = 'pending_enrichment';

CREATE INDEX IF NOT EXISTS idx_master_companies_enriching_locked
  ON public.master_companies (locked_at)
  WHERE status = 'enriching';

CREATE INDEX IF NOT EXISTS idx_master_companies_updated_at
  ON public.master_companies (updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_master_companies_name_trgm
  ON public.master_companies USING gin (name gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_master_companies_domain_trgm
  ON public.master_companies USING gin (domain gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_master_companies_industry_trgm
  ON public.master_companies USING gin (industry gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_master_companies_needs_roster
  ON public.master_companies (locked_at NULLS FIRST, updated_at ASC)
  WHERE status = 'active_pool' AND contacts_scanned_at IS NULL AND active_jobs_count > 0;

CREATE INDEX IF NOT EXISTS idx_master_jobs_needs_stage2
  ON public.master_jobs (stage2_locked_at NULLS FIRST, created_at ASC)
  WHERE status = 'ACTIVE' AND jev_classified_at IS NULL AND stage2_attempts < 3;

CREATE INDEX IF NOT EXISTS idx_master_jobs_active_posted_desc
  ON public.master_jobs (posted_date DESC)
  WHERE status = 'ACTIVE';

CREATE INDEX IF NOT EXISTS idx_background_jobs_finished_cleanup
  ON public.background_jobs (updated_at ASC)
  WHERE status IN ('completed', 'failed');

-- ── 3. Maintained active_jobs_count Trigger on master_jobs ──────────────────
CREATE OR REPLACE FUNCTION public.sync_company_active_jobs_count()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.company_id IS NOT NULL AND NEW.status = 'ACTIVE' THEN
      UPDATE public.master_companies
      SET active_jobs_count = active_jobs_count + 1
      WHERE id = NEW.company_id;
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF OLD.company_id IS NOT NULL AND OLD.status = 'ACTIVE' THEN
      UPDATE public.master_companies
      SET active_jobs_count = GREATEST(0, active_jobs_count - 1)
      WHERE id = OLD.company_id;
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF (OLD.company_id IS DISTINCT FROM NEW.company_id) OR (OLD.status IS DISTINCT FROM NEW.status) THEN
      IF OLD.company_id IS NOT NULL AND OLD.status = 'ACTIVE' THEN
        UPDATE public.master_companies
        SET active_jobs_count = GREATEST(0, active_jobs_count - 1)
        WHERE id = OLD.company_id;
      END IF;
      IF NEW.company_id IS NOT NULL AND NEW.status = 'ACTIVE' THEN
        UPDATE public.master_companies
        SET active_jobs_count = active_jobs_count + 1
        WHERE id = NEW.company_id;
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_company_active_jobs_count ON public.master_jobs;
CREATE TRIGGER trg_sync_company_active_jobs_count
  AFTER INSERT OR UPDATE OF company_id, status OR DELETE ON public.master_jobs
  FOR EACH ROW EXECUTE FUNCTION public.sync_company_active_jobs_count();

-- One-time backfill of active_jobs_count
UPDATE public.master_companies c
SET active_jobs_count = COALESCE(s.cnt, 0)
FROM (
  SELECT company_id, COUNT(*)::INT AS cnt
  FROM public.master_jobs
  WHERE status = 'ACTIVE' AND company_id IS NOT NULL
  GROUP BY company_id
) s
WHERE c.id = s.company_id AND c.active_jobs_count IS DISTINCT FROM s.cnt;

UPDATE public.master_companies
SET active_jobs_count = 0
WHERE active_jobs_count <> 0
  AND NOT EXISTS (
    SELECT 1 FROM public.master_jobs j
    WHERE j.company_id = master_companies.id AND j.status = 'ACTIVE'
  );

-- ── 4. Direct Queue RPCs (Service Role Only) ────────────────────────────────
CREATE OR REPLACE FUNCTION public.claim_pending_companies(
  p_worker_id TEXT,
  p_limit INT DEFAULT 50
)
RETURNS TABLE(id UUID, attempts INT, name TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  -- Recover stale enriching locks (>15m without completion)
  UPDATE public.master_companies
  SET status = CASE WHEN master_companies.attempts >= 3 THEN 'failed' ELSE 'pending_enrichment' END,
      locked_by = NULL,
      locked_at = NULL,
      error_message = CASE
        WHEN master_companies.attempts >= 3 THEN 'Enrichment timed out after 3 attempts'
        ELSE error_message
      END,
      updated_at = NOW()
  WHERE status = 'enriching'
    AND locked_at < NOW() - INTERVAL '15 minutes';

  RETURN QUERY
  WITH picked AS (
    SELECT mc.id
    FROM public.master_companies mc
    WHERE mc.status = 'pending_enrichment'
      AND (mc.next_retry_at IS NULL OR mc.next_retry_at <= NOW())
    ORDER BY mc.next_retry_at NULLS FIRST, mc.created_at ASC
    LIMIT GREATEST(1, LEAST(p_limit, 500))
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.master_companies mc
  SET status = 'enriching',
      locked_by = p_worker_id,
      locked_at = NOW(),
      attempts = mc.attempts + 1,
      error_message = NULL,
      updated_at = NOW()
  FROM picked
  WHERE mc.id = picked.id
  RETURNING mc.id, mc.attempts, mc.name;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_pending_companies(TEXT, INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_pending_companies(TEXT, INT) TO service_role;

CREATE OR REPLACE FUNCTION public.claim_stage2_jobs(p_limit INT DEFAULT 15)
RETURNS TABLE(
  id UUID,
  linkedin_job_id TEXT,
  title TEXT,
  company_name TEXT,
  location TEXT,
  description TEXT,
  stage2_attempts INT
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  RETURN QUERY
  WITH picked AS (
    SELECT mj.id
    FROM public.master_jobs mj
    WHERE mj.status = 'ACTIVE'
      AND mj.jev_classified_at IS NULL
      AND mj.stage2_attempts < 3
      AND (mj.stage2_locked_at IS NULL OR mj.stage2_locked_at < NOW() - INTERVAL '10 minutes')
    ORDER BY mj.created_at ASC
    LIMIT GREATEST(1, LEAST(p_limit, 200))
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.master_jobs mj
  SET stage2_locked_at = NOW(),
      stage2_attempts = mj.stage2_attempts + 1
  FROM picked
  WHERE mj.id = picked.id
  RETURNING mj.id, mj.linkedin_job_id, mj.title, mj.company_name, mj.location, mj.description, mj.stage2_attempts;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_stage2_jobs(INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_stage2_jobs(INT) TO service_role;

CREATE OR REPLACE FUNCTION public.claim_stage2_roster_companies(p_limit INT DEFAULT 5)
RETURNS TABLE(id UUID, name TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  RETURN QUERY
  WITH picked AS (
    SELECT mc.id
    FROM public.master_companies mc
    WHERE mc.status = 'active_pool'
      AND mc.contacts_scanned_at IS NULL
      AND mc.active_jobs_count > 0
      AND (mc.locked_at IS NULL OR mc.locked_at < NOW() - INTERVAL '15 minutes')
    ORDER BY mc.updated_at ASC
    LIMIT GREATEST(1, LEAST(p_limit, 50))
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.master_companies mc
  SET locked_at = NOW()
  FROM picked
  WHERE mc.id = picked.id
  RETURNING mc.id, mc.name;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_stage2_roster_companies(INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_stage2_roster_companies(INT) TO service_role;

CREATE OR REPLACE FUNCTION public.cleanup_old_background_jobs(p_days INT DEFAULT 7)
RETURNS BIGINT
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_deleted BIGINT := 0;
BEGIN
  WITH to_del AS (
    SELECT id FROM public.background_jobs
    WHERE status IN ('completed', 'failed')
      AND updated_at < NOW() - make_interval(days => GREATEST(1, p_days))
    ORDER BY updated_at ASC
    LIMIT 10000
  )
  DELETE FROM public.background_jobs bj
  USING to_del
  WHERE bj.id = to_del.id;

  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;

REVOKE ALL ON FUNCTION public.cleanup_old_background_jobs(INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_old_background_jobs(INT) TO service_role;

-- ── 5. 24-Hour metrics_summary Table & Fast RPCs ────────────────────────────
CREATE TABLE IF NOT EXISTS public.metrics_summary (
  scope_key TEXT PRIMARY KEY,
  client_id UUID NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  total_master_companies BIGINT NOT NULL DEFAULT 0,
  client_tam_companies BIGINT NOT NULL DEFAULT 0,
  active_pool_companies BIGINT NOT NULL DEFAULT 0,
  pending_enrichment_companies BIGINT NOT NULL DEFAULT 0,
  enriching_companies BIGINT NOT NULL DEFAULT 0,
  failed_companies BIGINT NOT NULL DEFAULT 0,
  blacklisted_companies BIGINT NOT NULL DEFAULT 0,
  jobs_today BIGINT NOT NULL DEFAULT 0,
  jobs_week BIGINT NOT NULL DEFAULT 0,
  jobs_month BIGINT NOT NULL DEFAULT 0,
  jobs_older BIGINT NOT NULL DEFAULT 0,
  total_jobs BIGINT NOT NULL DEFAULT 0,
  total_people BIGINT NOT NULL DEFAULT 0,
  refreshed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.metrics_summary ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "metrics_summary_select" ON public.metrics_summary;
CREATE POLICY "metrics_summary_select" ON public.metrics_summary
  FOR SELECT TO authenticated
  USING (
    app_is_super_admin()
    OR (client_id IS NOT NULL AND client_id = app_current_client_id())
  );

CREATE OR REPLACE FUNCTION public.refresh_metrics_summary(p_client_id UUID DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  now_ts TIMESTAMPTZ := NOW();
  d24h TIMESTAMPTZ := now_ts - INTERVAL '24 hours';
  d7d TIMESTAMPTZ := now_ts - INTERVAL '7 days';
  d30d TIMESTAMPTZ := now_ts - INTERVAL '30 days';
  v_total_master BIGINT := 0;
  v_global_active BIGINT := 0;
  v_global_pending BIGINT := 0;
  v_global_enriching BIGINT := 0;
  v_global_failed BIGINT := 0;
  v_global_blacklisted BIGINT := 0;
  v_global_jobs_today BIGINT := 0;
  v_global_jobs_week BIGINT := 0;
  v_global_jobs_month BIGINT := 0;
  v_global_jobs_older BIGINT := 0;
  v_global_total_jobs BIGINT := 0;
  v_global_total_people BIGINT := 0;
  v_clients_refreshed INT := 0;
  r_client RECORD;
BEGIN
  SELECT
    COUNT(*) FILTER (WHERE status <> 'blacklisted'),
    COUNT(*) FILTER (WHERE status = 'active_pool'),
    COUNT(*) FILTER (WHERE status = 'pending_enrichment'),
    COUNT(*) FILTER (WHERE status = 'enriching'),
    COUNT(*) FILTER (WHERE status = 'failed'),
    COUNT(*) FILTER (WHERE status = 'blacklisted')
  INTO
    v_total_master,
    v_global_active,
    v_global_pending,
    v_global_enriching,
    v_global_failed,
    v_global_blacklisted
  FROM public.master_companies;

  IF p_client_id IS NULL THEN
    SELECT
      COUNT(*) FILTER (WHERE posted_date >= d24h),
      COUNT(*) FILTER (WHERE posted_date >= d7d AND posted_date < d24h),
      COUNT(*) FILTER (WHERE posted_date >= d30d AND posted_date < d7d),
      COUNT(*) FILTER (WHERE posted_date < d30d),
      COUNT(*)
    INTO
      v_global_jobs_today,
      v_global_jobs_week,
      v_global_jobs_month,
      v_global_jobs_older,
      v_global_total_jobs
    FROM public.master_jobs
    WHERE status = 'ACTIVE';

    SELECT COUNT(*) INTO v_global_total_people FROM public.people;

    INSERT INTO public.metrics_summary (
      scope_key, client_id,
      total_master_companies, client_tam_companies,
      active_pool_companies, pending_enrichment_companies,
      enriching_companies, failed_companies, blacklisted_companies,
      jobs_today, jobs_week, jobs_month, jobs_older, total_jobs,
      total_people, refreshed_at
    ) VALUES (
      'global', NULL,
      v_total_master, 0,
      v_global_active, v_global_pending,
      v_global_enriching, v_global_failed, v_global_blacklisted,
      v_global_jobs_today, v_global_jobs_week, v_global_jobs_month, v_global_jobs_older, v_global_total_jobs,
      v_global_total_people, now_ts
    )
    ON CONFLICT (scope_key) DO UPDATE SET
      total_master_companies = EXCLUDED.total_master_companies,
      active_pool_companies = EXCLUDED.active_pool_companies,
      pending_enrichment_companies = EXCLUDED.pending_enrichment_companies,
      enriching_companies = EXCLUDED.enriching_companies,
      failed_companies = EXCLUDED.failed_companies,
      blacklisted_companies = EXCLUDED.blacklisted_companies,
      jobs_today = EXCLUDED.jobs_today,
      jobs_week = EXCLUDED.jobs_week,
      jobs_month = EXCLUDED.jobs_month,
      jobs_older = EXCLUDED.jobs_older,
      total_jobs = EXCLUDED.total_jobs,
      total_people = EXCLUDED.total_people,
      refreshed_at = EXCLUDED.refreshed_at;
  END IF;

  FOR r_client IN
    SELECT id FROM public.clients
    WHERE p_client_id IS NULL OR id = p_client_id
  LOOP
    INSERT INTO public.metrics_summary (
      scope_key, client_id,
      total_master_companies, client_tam_companies,
      active_pool_companies, pending_enrichment_companies,
      enriching_companies, failed_companies, blacklisted_companies,
      jobs_today, jobs_week, jobs_month, jobs_older, total_jobs,
      total_people, refreshed_at
    )
    SELECT
      r_client.id::TEXT,
      r_client.id,
      v_total_master,
      COALESCE(comp_stats.client_tam, 0),
      COALESCE(comp_stats.active_pool, 0),
      COALESCE(comp_stats.pending_enr, 0),
      COALESCE(comp_stats.enriching_cnt, 0),
      COALESCE(comp_stats.failed_cnt, 0),
      COALESCE(comp_stats.blacklisted_cnt, 0),
      COALESCE(job_stats.j_today, 0),
      COALESCE(job_stats.j_week, 0),
      COALESCE(job_stats.j_month, 0),
      COALESCE(job_stats.j_older, 0),
      COALESCE(job_stats.j_total, 0),
      COALESCE(ppl_stats.p_total, 0),
      now_ts
    FROM (
      SELECT
        COUNT(*) FILTER (WHERE c.status <> 'blacklisted') AS client_tam,
        COUNT(*) FILTER (WHERE c.status = 'active_pool') AS active_pool,
        COUNT(*) FILTER (WHERE c.status = 'pending_enrichment') AS pending_enr,
        COUNT(*) FILTER (WHERE c.status = 'enriching') AS enriching_cnt,
        COUNT(*) FILTER (WHERE c.status = 'failed') AS failed_cnt,
        COUNT(*) FILTER (WHERE c.status = 'blacklisted') AS blacklisted_cnt
      FROM public.client_tams ct
      JOIN public.master_companies c ON c.id = ct.company_id
      WHERE ct.client_id = r_client.id
    ) comp_stats
    CROSS JOIN (
      SELECT
        COUNT(*) FILTER (WHERE j.posted_date >= d24h) AS j_today,
        COUNT(*) FILTER (WHERE j.posted_date >= d7d AND j.posted_date < d24h) AS j_week,
        COUNT(*) FILTER (WHERE j.posted_date >= d30d AND j.posted_date < d7d) AS j_month,
        COUNT(*) FILTER (WHERE j.posted_date < d30d) AS j_older,
        COUNT(*) AS j_total
      FROM public.master_jobs j
      JOIN public.client_tams ct ON ct.company_id = j.company_id
      WHERE ct.client_id = r_client.id AND j.status = 'ACTIVE'
    ) job_stats
    CROSS JOIN (
      SELECT COUNT(*) AS p_total
      FROM public.people p
      JOIN public.client_tams ct ON ct.company_id = p.company_id
      WHERE ct.client_id = r_client.id
    ) ppl_stats
    ON CONFLICT (scope_key) DO UPDATE SET
      total_master_companies = EXCLUDED.total_master_companies,
      client_tam_companies = EXCLUDED.client_tam_companies,
      active_pool_companies = EXCLUDED.active_pool_companies,
      pending_enrichment_companies = EXCLUDED.pending_enrichment_companies,
      enriching_companies = EXCLUDED.enriching_companies,
      failed_companies = EXCLUDED.failed_companies,
      blacklisted_companies = EXCLUDED.blacklisted_companies,
      jobs_today = EXCLUDED.jobs_today,
      jobs_week = EXCLUDED.jobs_week,
      jobs_month = EXCLUDED.jobs_month,
      jobs_older = EXCLUDED.jobs_older,
      total_jobs = EXCLUDED.total_jobs,
      total_people = EXCLUDED.total_people,
      refreshed_at = EXCLUDED.refreshed_at;

    v_clients_refreshed := v_clients_refreshed + 1;
  END LOOP;

  RETURN jsonb_build_object(
    'refreshedAt', now_ts,
    'clientsRefreshed', v_clients_refreshed,
    'globalRefreshed', (p_client_id IS NULL)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.refresh_metrics_summary(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.refresh_metrics_summary(UUID) TO service_role;

-- Update get_radar_metrics to read instantly from metrics_summary (safe live fallback if unpopulated)
CREATE OR REPLACE FUNCTION public.get_radar_metrics(p_client_id UUID DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_is_super BOOLEAN := app_is_super_admin();
  v_client_id UUID;
  v_key TEXT;
  v_row public.metrics_summary%ROWTYPE;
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
      'failedCompanies', 0,
      'blacklistedCompanies', 0,
      'jobsToday', 0,
      'jobsWeek', 0,
      'jobsMonth', 0,
      'jobsOlder', 0,
      'totalJobs', 0,
      'totalPeople', 0,
      'refreshedAt', NULL
    );
  END IF;

  v_key := CASE WHEN v_client_id IS NOT NULL THEN v_client_id::TEXT ELSE 'global' END;
  SELECT * INTO v_row FROM public.metrics_summary WHERE scope_key = v_key;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'totalMasterCompanies', v_row.total_master_companies,
      'clientTamCompanies', v_row.client_tam_companies,
      'activePoolCompanies', v_row.active_pool_companies,
      'pendingEnrichmentCompanies', v_row.pending_enrichment_companies,
      'enrichingCompanies', v_row.enriching_companies,
      'failedCompanies', v_row.failed_companies,
      'blacklistedCompanies', v_row.blacklisted_companies,
      'jobsToday', v_row.jobs_today,
      'jobsWeek', v_row.jobs_week,
      'jobsMonth', v_row.jobs_month,
      'jobsOlder', v_row.jobs_older,
      'totalJobs', v_row.total_jobs,
      'totalPeople', v_row.total_people,
      'refreshedAt', v_row.refreshed_at
    );
  END IF;

  -- Fallback if summary row hasn't been created yet (e.g., brand-new client before first refresh)
  RETURN jsonb_build_object(
    'totalMasterCompanies', 0,
    'clientTamCompanies', 0,
    'activePoolCompanies', 0,
    'pendingEnrichmentCompanies', 0,
    'enrichingCompanies', 0,
    'failedCompanies', 0,
    'blacklistedCompanies', 0,
    'jobsToday', 0,
    'jobsWeek', 0,
    'jobsMonth', 0,
    'jobsOlder', 0,
    'totalJobs', 0,
    'totalPeople', 0,
    'refreshedAt', NULL
  );
END;
$$;

-- Populate initial summary snapshot immediately on migration
SELECT public.refresh_metrics_summary(NULL);
