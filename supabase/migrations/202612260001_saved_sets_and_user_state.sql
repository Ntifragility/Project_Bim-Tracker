-- supabase/migrations/202612260001_saved_sets_and_user_state.sql
-- Versioned additive migration for central Supabase project:
--   1. public.saved_sets        — user-scoped & connection-scoped Search / Selection Sets
--   2. public.user_viewpoints   — user-scoped durable camera viewpoints
--   3. public.preferences.ui_prefs — durable user UI preferences JSONB
--
-- Security model:
--   - Uses existing anon public key + authenticated user JWT (auth.uid()).
--   - Zero service_role or target credentials exposed to the client.
--   - RLS enforces auth.uid() ownership AND current public.memberships grants
--     (can_read for SELECT, can_write for INSERT/UPDATE/DELETE, including WITH CHECK).
--   - Trigger prevents owner_id or connection_id reassignment on UPDATE.

-- 1. saved_sets
CREATE TABLE IF NOT EXISTS public.saved_sets (
  id uuid PRIMARY KEY,
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  connection_id uuid NOT NULL REFERENCES public.connections(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  kind text NOT NULL CHECK (kind IN ('search', 'selection')),
  schema_version integer NOT NULL DEFAULT 1 CHECK (schema_version >= 1),
  definition jsonb NOT NULL CHECK (
    jsonb_typeof(definition) = 'object'
    AND octet_length(definition::text) <= 262144
  ),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_saved_sets_scope
  ON public.saved_sets (owner_id, connection_id);

CREATE UNIQUE INDEX IF NOT EXISTS uq_saved_sets_scope_name_ci
  ON public.saved_sets (owner_id, connection_id, lower(btrim(name)));

CREATE OR REPLACE FUNCTION public.saved_sets_guard_update()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.owner_id IS DISTINCT FROM OLD.owner_id THEN
    RAISE EXCEPTION 'saved_sets.owner_id is immutable' USING ERRCODE = '42501';
  END IF;
  IF NEW.connection_id IS DISTINCT FROM OLD.connection_id THEN
    RAISE EXCEPTION 'saved_sets.connection_id is immutable' USING ERRCODE = '42501';
  END IF;
  IF NEW.kind IS DISTINCT FROM OLD.kind THEN
    RAISE EXCEPTION 'saved_sets.kind is immutable' USING ERRCODE = '22023';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_saved_sets_guard_update ON public.saved_sets;
CREATE TRIGGER trg_saved_sets_guard_update
  BEFORE UPDATE ON public.saved_sets
  FOR EACH ROW
  EXECUTE FUNCTION public.saved_sets_guard_update();

ALTER TABLE public.saved_sets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.saved_sets FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.saved_sets TO authenticated;

DROP POLICY IF EXISTS "saved_sets_select_own_authorized" ON public.saved_sets;
CREATE POLICY "saved_sets_select_own_authorized"
  ON public.saved_sets
  FOR SELECT
  TO authenticated
  USING (
    owner_id = auth.uid()
    AND EXISTS (
      SELECT 1
      FROM public.memberships m
      WHERE m.user_id = auth.uid()
        AND m.connection_id = saved_sets.connection_id
        AND m.can_read = true
    )
  );

DROP POLICY IF EXISTS "saved_sets_insert_own_authorized" ON public.saved_sets;
CREATE POLICY "saved_sets_insert_own_authorized"
  ON public.saved_sets
  FOR INSERT
  TO authenticated
  WITH CHECK (
    owner_id = auth.uid()
    AND EXISTS (
      SELECT 1
      FROM public.memberships m
      WHERE m.user_id = auth.uid()
        AND m.connection_id = saved_sets.connection_id
        AND m.can_write = true
    )
  );

DROP POLICY IF EXISTS "saved_sets_update_own_authorized" ON public.saved_sets;
CREATE POLICY "saved_sets_update_own_authorized"
  ON public.saved_sets
  FOR UPDATE
  TO authenticated
  USING (
    owner_id = auth.uid()
    AND EXISTS (
      SELECT 1
      FROM public.memberships m
      WHERE m.user_id = auth.uid()
        AND m.connection_id = saved_sets.connection_id
        AND m.can_write = true
    )
  )
  WITH CHECK (
    owner_id = auth.uid()
    AND EXISTS (
      SELECT 1
      FROM public.memberships m
      WHERE m.user_id = auth.uid()
        AND m.connection_id = saved_sets.connection_id
        AND m.can_write = true
    )
  );

DROP POLICY IF EXISTS "saved_sets_delete_own_authorized" ON public.saved_sets;
CREATE POLICY "saved_sets_delete_own_authorized"
  ON public.saved_sets
  FOR DELETE
  TO authenticated
  USING (
    owner_id = auth.uid()
    AND EXISTS (
      SELECT 1
      FROM public.memberships m
      WHERE m.user_id = auth.uid()
        AND m.connection_id = saved_sets.connection_id
        AND m.can_write = true
    )
  );

-- 2. user_viewpoints (replaces browser localStorage viewpoints persistence)
CREATE TABLE IF NOT EXISTS public.user_viewpoints (
  id uuid PRIMARY KEY,
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  connection_id uuid NOT NULL REFERENCES public.connections(id) ON DELETE CASCADE,
  model_key text NOT NULL DEFAULT 'default' CHECK (char_length(btrim(model_key)) BETWEEN 1 AND 200),
  payload jsonb NOT NULL CHECK (
    jsonb_typeof(payload) = 'object'
    AND octet_length(payload::text) <= 262144
  ),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (owner_id, connection_id, model_key)
);

ALTER TABLE public.user_viewpoints ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.user_viewpoints FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.user_viewpoints TO authenticated;

DROP POLICY IF EXISTS "user_viewpoints_select" ON public.user_viewpoints;
CREATE POLICY "user_viewpoints_select"
  ON public.user_viewpoints
  FOR SELECT
  TO authenticated
  USING (
    owner_id = auth.uid()
    AND EXISTS (
      SELECT 1 FROM public.memberships m
      WHERE m.user_id = auth.uid()
        AND m.connection_id = user_viewpoints.connection_id
        AND m.can_read = true
    )
  );

DROP POLICY IF EXISTS "user_viewpoints_write" ON public.user_viewpoints;
CREATE POLICY "user_viewpoints_write"
  ON public.user_viewpoints
  FOR ALL
  TO authenticated
  USING (
    owner_id = auth.uid()
    AND EXISTS (
      SELECT 1 FROM public.memberships m
      WHERE m.user_id = auth.uid()
        AND m.connection_id = user_viewpoints.connection_id
        AND m.can_write = true
    )
  )
  WITH CHECK (
    owner_id = auth.uid()
    AND EXISTS (
      SELECT 1 FROM public.memberships m
      WHERE m.user_id = auth.uid()
        AND m.connection_id = user_viewpoints.connection_id
        AND m.can_write = true
    )
  );

-- 3. Durable UI preferences on existing public.preferences table
ALTER TABLE public.preferences
  ADD COLUMN IF NOT EXISTS ui_prefs jsonb NOT NULL DEFAULT '{}'::jsonb;
