-- docs/specs/tray/supabase-central-schema.sql
-- Central Supabase Auth & Connection Directory schema (Stage 2).
-- Admins provision connections and memberships; users only read their own memberships,
-- safe connection picker fields (id, label, project_code), and their own last_connection_id preference.

CREATE TABLE IF NOT EXISTS public.connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  label text NOT NULL,
  project_code text NOT NULL,
  target_url text NOT NULL,
  secret_ref text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.memberships (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  connection_id uuid NOT NULL REFERENCES public.connections(id) ON DELETE CASCADE,
  can_read boolean NOT NULL DEFAULT true,
  can_write boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, connection_id)
);

CREATE TABLE IF NOT EXISTS public.preferences (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  last_connection_id uuid REFERENCES public.connections(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.preferences ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.connections FROM anon, authenticated;
REVOKE ALL ON TABLE public.memberships FROM anon, authenticated;
REVOKE ALL ON TABLE public.preferences FROM anon, authenticated;

-- Safe picker view exposing only non-secret fields to authorized authenticated members
CREATE OR REPLACE VIEW public.authorized_connections AS
SELECT
  c.id,
  c.label,
  c.project_code,
  m.can_read,
  m.can_write
FROM public.connections c
JOIN public.memberships m ON m.connection_id = c.id
WHERE m.user_id = auth.uid() AND (m.can_read OR m.can_write);

GRANT SELECT ON public.authorized_connections TO authenticated;
GRANT SELECT ON public.memberships TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.preferences TO authenticated;

-- Isolate memberships to the signed-in user (admin writes via service_role / Studio)
DROP POLICY IF EXISTS "Users read own memberships" ON public.memberships;
CREATE POLICY "Users read own memberships"
  ON public.memberships
  FOR SELECT
  TO authenticated
  USING (user_id = auth.uid());

-- Isolate preferences to the signed-in user
DROP POLICY IF EXISTS "Users manage own preferences" ON public.preferences;
CREATE POLICY "Users manage own preferences"
  ON public.preferences
  FOR ALL
  TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());
