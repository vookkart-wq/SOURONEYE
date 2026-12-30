-- ═══════════════════════════════════════════════════════════════════════════
-- SOURONEYE V2 — Migration 0004: Server-Side Streaming CSV Imports (COPY)
-- Stores chunked upload metadata & progress for 100k–10M row CSV imports.
-- Idempotent: safe to run multiple times.
-- ═══════════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS public.tam_imports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id UUID NULL REFERENCES public.clients(id) ON DELETE SET NULL,
  created_by UUID NULL,
  filename TEXT NOT NULL,
  file_path TEXT NOT NULL,
  file_size_bytes BIGINT NOT NULL DEFAULT 0,
  bytes_received BIGINT NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'uploading'
    CHECK (status IN ('uploading', 'queued', 'processing', 'completed', 'failed')),
  processed_rows BIGINT NOT NULL DEFAULT 0,
  total_rows BIGINT NOT NULL DEFAULT 0,
  created_count BIGINT NOT NULL DEFAULT 0,
  reused_count BIGINT NOT NULL DEFAULT 0,
  linked_count BIGINT NOT NULL DEFAULT 0,
  skipped_blacklisted BIGINT NOT NULL DEFAULT 0,
  skipped_invalid BIGINT NOT NULL DEFAULT 0,
  error_message TEXT NULL,
  locked_by TEXT NULL,
  locked_at TIMESTAMPTZ NULL,
  started_at TIMESTAMPTZ NULL,
  finished_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_tam_imports_status_created
  ON public.tam_imports (status, created_at ASC)
  WHERE status IN ('queued', 'processing');

CREATE INDEX IF NOT EXISTS idx_tam_imports_client_created
  ON public.tam_imports (client_id, created_at DESC);

ALTER TABLE public.tam_imports ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tam_imports_select" ON public.tam_imports;
CREATE POLICY "tam_imports_select" ON public.tam_imports
  FOR SELECT TO authenticated
  USING (
    app_is_super_admin()
    OR (client_id IS NOT NULL AND client_id = app_current_client_id())
  );

CREATE OR REPLACE FUNCTION public.claim_pending_tam_imports(
  p_worker_id TEXT,
  p_limit INT DEFAULT 1
)
RETURNS SETOF public.tam_imports
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  -- Re-queue stale processing imports (>30m without update)
  UPDATE public.tam_imports
  SET status = 'queued', locked_by = NULL, locked_at = NULL, updated_at = NOW()
  WHERE status = 'processing'
    AND updated_at < NOW() - INTERVAL '30 minutes';

  RETURN QUERY
  WITH picked AS (
    SELECT ti.id
    FROM public.tam_imports ti
    WHERE ti.status = 'queued'
    ORDER BY ti.created_at ASC
    LIMIT GREATEST(1, LEAST(p_limit, 5))
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.tam_imports ti
  SET status = 'processing',
      locked_by = p_worker_id,
      locked_at = NOW(),
      started_at = COALESCE(ti.started_at, NOW()),
      error_message = NULL,
      updated_at = NOW()
  FROM picked
  WHERE ti.id = picked.id
  RETURNING ti.*;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_pending_tam_imports(TEXT, INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_pending_tam_imports(TEXT, INT) TO service_role;
