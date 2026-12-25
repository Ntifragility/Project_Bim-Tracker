-- docs/specs/tray/supabase-schema.sql
-- Target Supabase PostgreSQL schema for Cable Tray Engineering Tag Registry (AVEVA-style Compare & Update)
-- Migration Gate (Stage 3): revokes all direct anonymous & authenticated client access so only the
-- server-side Edge Function gateway (`service_role` / narrowly scoped server secret) can read or write.

CREATE TABLE IF NOT EXISTS public.tray_tag_registry (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_code text NOT NULL DEFAULT 'DEFAULT',
  unique_tag text NOT NULL,
  sub_tipo text NOT NULL DEFAULT '',
  tension text NOT NULL DEFAULT '',
  esc_acc text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text,
  CONSTRAINT tray_tag_registry_project_tag_uniq UNIQUE (project_code, unique_tag)
);

CREATE INDEX IF NOT EXISTS idx_tray_tag_registry_lookup
  ON public.tray_tag_registry (project_code, upper(btrim(unique_tag)));

-- Automatically maintain updated_at on every UPDATE
CREATE OR REPLACE FUNCTION public.set_tray_tag_registry_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_tray_tag_registry_updated_at ON public.tray_tag_registry;
CREATE TRIGGER trg_tray_tag_registry_updated_at
  BEFORE UPDATE ON public.tray_tag_registry
  FOR EACH ROW
  EXECUTE FUNCTION public.set_tray_tag_registry_updated_at();

-- Lock down Row-Level Security (RLS) and revoke legacy anon/authenticated privileges
REVOKE ALL ON TABLE public.tray_tag_registry FROM anon, authenticated;
REVOKE USAGE ON SCHEMA public FROM anon;

ALTER TABLE public.tray_tag_registry ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow read tray_tag_registry" ON public.tray_tag_registry;
DROP POLICY IF EXISTS "Allow upsert tray_tag_registry" ON public.tray_tag_registry;
DROP POLICY IF EXISTS "Allow update tray_tag_registry" ON public.tray_tag_registry;

-- Explicit deny-all policy for anon and authenticated roles; service_role bypasses RLS server-side.
DROP POLICY IF EXISTS "Deny direct client access to tray_tag_registry" ON public.tray_tag_registry;
CREATE POLICY "Deny direct client access to tray_tag_registry"
  ON public.tray_tag_registry
  AS RESTRICTIVE
  FOR ALL
  TO anon, authenticated
  USING (false)
  WITH CHECK (false);
