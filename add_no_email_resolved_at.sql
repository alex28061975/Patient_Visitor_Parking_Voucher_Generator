-- ============================================================
-- Migration: Add no_email_resolved_at column to permits table
-- ============================================================

ALTER TABLE public.permits
ADD COLUMN IF NOT EXISTS no_email_resolved_at TIMESTAMPTZ;

NOTIFY pgrst, 'reload schema';
