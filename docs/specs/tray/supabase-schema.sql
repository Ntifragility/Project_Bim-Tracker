-- docs/specs/tray/supabase-schema.sql
-- Supabase PostgreSQL schema for Cable Tray Engineering Tag Registry (AVEVA-style Compare & Update)
-- Paste and run this script inside Supabase Studio -> SQL Editor.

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

-- Enable Row-Level Security (RLS) and table-level privileges for PostgREST roles
GRANT USAGE ON SCHEMA public TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.tray_tag_registry TO anon, authenticated;

ALTER TABLE public.tray_tag_registry ENABLE ROW LEVEL SECURITY;

-- Policy template for client viewer access via Supabase publishable/anon key.
-- Tighten `USING` / `WITH CHECK` to `auth.role() = 'authenticated'` or specific `project_code` values if desired.
DROP POLICY IF EXISTS "Allow read tray_tag_registry" ON public.tray_tag_registry;
CREATE POLICY "Allow read tray_tag_registry"
  ON public.tray_tag_registry
  FOR SELECT
  TO anon, authenticated
  USING (true);

DROP POLICY IF EXISTS "Allow upsert tray_tag_registry" ON public.tray_tag_registry;
CREATE POLICY "Allow upsert tray_tag_registry"
  ON public.tray_tag_registry
  FOR INSERT
  TO anon, authenticated
  WITH CHECK (char_length(btrim(unique_tag)) > 0);

DROP POLICY IF EXISTS "Allow update tray_tag_registry" ON public.tray_tag_registry;
CREATE POLICY "Allow update tray_tag_registry"
  ON public.tray_tag_registry
  FOR UPDATE
  TO anon, authenticated
  USING (true)
  WITH CHECK (char_length(btrim(unique_tag)) > 0);
