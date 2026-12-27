-- supabase/migrations/202612260002_globalid_sync_optional_unique_tag.sql
-- Versioned additive migration for Tray Engineering Tag Registry:
--   1. public.tray_source_models — project-scoped logical source model registry (UUID per logical model)
--   2. public.tray_tag_registry  — GlobalId-scoped identity (project_code, source_model_id, ifc_global_id)
--                                  with optional nullable unique_tag (project-wide unique when non-NULL)
--   3. Immutability + new-write identity guard trigger
--   4. RLS policies deriving project authorization via caller-scoped public.tray_local_access
--      (requires can_read for reads, can_read + can_write on same row for writes; no direct connections grants)
--   5. Atomic single-transaction batch RPC (tray_registry_apply_batch) + dry-run backfill preview
--
-- Deployment order:
--   1) Run read-only supabase/preflight/202612260002_preflight_audit.sql first.
--   2) Snapshot rows, grants, and policies in staging first.
--   3) Apply this migration (captures prior policies/grants in snapshot table).
--   4) Deploy updated supabase/functions/tray-registry-gateway/index.ts.
--   5) Deploy updated client app.
--   6) Once all legacy tag-only rows are bound via backfill, run Phase 2 NOT NULL tightening.

BEGIN;

-- ── 0. Pre-flight data integrity, caller-scoped view & policy audit (fail closed) ──
DO $$
DECLARE
  v_blank_count integer;
  v_collision_count integer;
  v_view_oid oid;
  v_view_def text;
  v_col_count integer;
  v_unexpected_policy record;
BEGIN
  -- 0a. Verify public.tray_local_access view exists, exposes required columns, grants SELECT to authenticated, and isolates by auth.uid()
  SELECT c.oid INTO v_view_oid
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND c.relname = 'tray_local_access'
    AND c.relkind IN ('v', 'm');

  IF v_view_oid IS NULL THEN
    RAISE EXCEPTION 'Migration aborted: required caller-scoped view public.tray_local_access is missing.'
      USING ERRCODE = '42P01';
  END IF;

  SELECT count(*) INTO v_col_count
  FROM information_schema.columns
  WHERE table_schema = 'public'
    AND table_name = 'tray_local_access'
    AND column_name IN ('id', 'project_code', 'can_read', 'can_write');

  IF v_col_count < 4 THEN
    RAISE EXCEPTION 'Migration aborted: public.tray_local_access must expose columns (id, project_code, can_read, can_write); found %.', v_col_count
      USING ERRCODE = '42703';
  END IF;

  IF NOT has_table_privilege('authenticated', 'public.tray_local_access', 'SELECT') THEN
    RAISE EXCEPTION 'Migration aborted: role authenticated lacks SELECT privilege on public.tray_local_access.'
      USING ERRCODE = '42501';
  END IF;

  v_view_def := pg_get_viewdef(v_view_oid, true);
  IF v_view_def IS NULL OR v_view_def !~* 'auth\.uid\(\)' THEN
    RAISE EXCEPTION 'Migration aborted: public.tray_local_access definition does not reference auth.uid() for caller isolation.'
      USING ERRCODE = '42501';
  END IF;

  -- 0b. Stop on unexpected RLS policies (never blanket-drop unaudited policies)
  FOR v_unexpected_policy IN
    SELECT tablename, policyname
    FROM pg_policies
    WHERE schemaname = 'public'
      AND (
        (
          tablename = 'tray_tag_registry'
          AND policyname NOT IN (
            'tray_member_read',
            'tray_member_write',
            'tray_member_update',
            'tray_member_delete',
            'tray_tag_registry_select_authorized',
            'tray_tag_registry_insert_authorized',
            'tray_tag_registry_update_authorized',
            'tray_tag_registry_delete_authorized'
          )
        )
        OR (
          tablename = 'tray_source_models'
          AND policyname NOT IN (
            'tray_source_models_select_authorized',
            'tray_source_models_insert_authorized',
            'tray_source_models_update_authorized'
          )
        )
      )
  LOOP
    RAISE EXCEPTION 'Migration aborted: unexpected RLS policy "%" on public.%. Review manually before migrating.',
      v_unexpected_policy.policyname, v_unexpected_policy.tablename
      USING ERRCODE = '42501';
  END LOOP;

  -- 0c. Data integrity checks on existing unique_tag values
  SELECT count(*) INTO v_blank_count
  FROM public.tray_tag_registry
  WHERE unique_tag IS NOT NULL AND btrim(unique_tag) = '';

  IF v_blank_count > 0 THEN
    RAISE EXCEPTION 'Migration aborted: % blank/whitespace-only unique_tag row(s) exist in public.tray_tag_registry. Clean or NULL them before migrating.', v_blank_count
      USING ERRCODE = '23514';
  END IF;

  SELECT count(*) INTO v_collision_count
  FROM (
    SELECT project_code, upper(btrim(unique_tag))
    FROM public.tray_tag_registry
    WHERE unique_tag IS NOT NULL
    GROUP BY project_code, upper(btrim(unique_tag))
    HAVING count(*) > 1
  ) dup;

  IF v_collision_count > 0 THEN
    RAISE EXCEPTION 'Migration aborted: % normalized (project_code, upper(btrim(unique_tag))) collision group(s) exist. Resolve duplicates before migrating.', v_collision_count
      USING ERRCODE = '23505';
  END IF;
END;
$$;

-- ── 0d. Capture prior RLS policies and table grants for deterministic rollback ──
CREATE TABLE IF NOT EXISTS public.tray_registry_migration_202612260002_snapshot (
  captured_at timestamptz NOT NULL DEFAULT now(),
  kind text NOT NULL CHECK (kind IN ('policy', 'grant')),
  table_name text NOT NULL,
  object_name text NOT NULL,
  definition text NOT NULL
);

REVOKE ALL ON TABLE public.tray_registry_migration_202612260002_snapshot FROM PUBLIC, anon, authenticated;

DO $$
BEGIN
  -- Capture only once so re-runs never overwrite the original pre-migration baseline
  IF NOT EXISTS (SELECT 1 FROM public.tray_registry_migration_202612260002_snapshot) THEN
    INSERT INTO public.tray_registry_migration_202612260002_snapshot (kind, table_name, object_name, definition)
    SELECT
      'policy',
      p.tablename,
      p.policyname,
      format(
        'CREATE POLICY %I ON public.%I AS %s FOR %s TO %s%s%s;',
        p.policyname,
        p.tablename,
        p.permissive,
        p.cmd,
        array_to_string(p.roles, ', '),
        CASE WHEN p.qual IS NOT NULL THEN ' USING (' || p.qual || ')' ELSE '' END,
        CASE WHEN p.with_check IS NOT NULL THEN ' WITH CHECK (' || p.with_check || ')' ELSE '' END
      )
    FROM pg_policies p
    WHERE p.schemaname = 'public'
      AND p.tablename IN ('tray_tag_registry', 'tray_source_models');

    INSERT INTO public.tray_registry_migration_202612260002_snapshot (kind, table_name, object_name, definition)
    SELECT
      'grant',
      g.table_name,
      g.grantee,
      format(
        'GRANT %s ON TABLE public.%I TO %I;',
        string_agg(g.privilege_type, ', ' ORDER BY g.privilege_type),
        g.table_name,
        g.grantee
      )
    FROM information_schema.role_table_grants g
    WHERE g.table_schema = 'public'
      AND g.table_name IN ('tray_tag_registry', 'tray_source_models')
      AND g.grantee IN ('anon', 'authenticated')
    GROUP BY g.table_name, g.grantee;
  END IF;
END;
$$;

-- ── 1. Logical source model table ──────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.tray_source_models (
  project_code text NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  label text NOT NULL CHECK (btrim(label) <> ''),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_code, id)
);

CREATE INDEX IF NOT EXISTS idx_tray_source_models_project
  ON public.tray_source_models (project_code, label);

ALTER TABLE public.tray_source_models ENABLE ROW LEVEL SECURITY;

-- ── 2. Extend public.tray_tag_registry (preserving existing UUIDs & constraints)
ALTER TABLE public.tray_tag_registry
  ALTER COLUMN unique_tag DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS source_model_id uuid,
  ADD COLUMN IF NOT EXISTS ifc_global_id text COLLATE "C";

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'tray_source_fk'
  ) THEN
    ALTER TABLE public.tray_tag_registry
      ADD CONSTRAINT tray_source_fk FOREIGN KEY (project_code, source_model_id)
        REFERENCES public.tray_source_models(project_code, id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'tray_identity_pair'
  ) THEN
    ALTER TABLE public.tray_tag_registry
      ADD CONSTRAINT tray_identity_pair CHECK (
        (source_model_id IS NULL AND ifc_global_id IS NULL AND unique_tag IS NOT NULL)
        OR (
          source_model_id IS NOT NULL
          AND ifc_global_id IS NOT NULL
          AND ifc_global_id ~ '^[0-3][0-9A-Za-z_$]{21}$'
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'tray_identity_uniq'
  ) THEN
    ALTER TABLE public.tray_tag_registry
      ADD CONSTRAINT tray_identity_uniq
        UNIQUE (project_code, source_model_id, ifc_global_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'tray_tag_nonblank'
  ) THEN
    ALTER TABLE public.tray_tag_registry
      ADD CONSTRAINT tray_tag_nonblank CHECK (
        unique_tag IS NULL OR btrim(unique_tag) <> ''
      );
  END IF;
END;
$$;

CREATE UNIQUE INDEX IF NOT EXISTS tray_tag_normalized_uniq
  ON public.tray_tag_registry (project_code, upper(btrim(unique_tag)))
  WHERE unique_tag IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_tray_tag_registry_source
  ON public.tray_tag_registry (project_code, source_model_id)
  WHERE source_model_id IS NOT NULL;

-- ── 3. Identity immutability, DB-boundary concurrency & strictly advancing updated_at ──
CREATE OR REPLACE FUNCTION public.tray_tag_registry_guard_identity()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_expected_raw text;
  v_expected_ts timestamptz;
BEGIN
  -- Trim blank unique_tag to NULL so untagged rows store NULL consistently
  IF NEW.unique_tag IS NOT NULL AND btrim(NEW.unique_tag) = '' THEN
    NEW.unique_tag := NULL;
  ELSIF NEW.unique_tag IS NOT NULL THEN
    NEW.unique_tag := btrim(NEW.unique_tag);
  END IF;

  -- Cutover rule: all NEW inserts must supply a complete GlobalId identity
  IF TG_OP = 'INSERT' THEN
    IF NEW.source_model_id IS NULL OR NEW.ifc_global_id IS NULL THEN
      RAISE EXCEPTION 'New tray_tag_registry rows require both source_model_id and ifc_global_id'
        USING ERRCODE = '23514';
    END IF;
    NEW.updated_at := clock_timestamp();
    RETURN NEW;
  END IF;

  -- UPDATE rules: project_code is always immutable; identity is immutable once bound
  IF NEW.project_code IS DISTINCT FROM OLD.project_code THEN
    RAISE EXCEPTION 'tray_tag_registry.project_code is immutable' USING ERRCODE = '42501';
  END IF;

  IF OLD.source_model_id IS NOT NULL AND NEW.source_model_id IS DISTINCT FROM OLD.source_model_id THEN
    RAISE EXCEPTION 'tray_tag_registry.source_model_id is immutable once bound' USING ERRCODE = '42501';
  END IF;

  IF OLD.ifc_global_id IS NOT NULL AND NEW.ifc_global_id IS DISTINCT FROM OLD.ifc_global_id THEN
    RAISE EXCEPTION 'tray_tag_registry.ifc_global_id is immutable once bound' USING ERRCODE = '42501';
  END IF;

  -- DB-boundary optimistic concurrency enforcement for authenticated direct clients
  -- Blocks direct PATCH and ON CONFLICT DO UPDATE (merge-duplicates) bypasses.
  IF current_user = 'authenticated' THEN
    v_expected_raw := NULLIF(btrim(COALESCE(current_setting('app.expected_updated_at', true), '')), '');
    IF v_expected_raw IS NULL THEN
      RAISE EXCEPTION 'Optimistic concurrency check required: expected updated_at missing (use tray_registry_apply_batch)'
        USING ERRCODE = '40001';
    END IF;
    BEGIN
      v_expected_ts := v_expected_raw::timestamptz;
    EXCEPTION WHEN invalid_text_representation OR datetime_field_overflow THEN
      RAISE EXCEPTION 'Invalid app.expected_updated_at timestamp'
        USING ERRCODE = '22023';
    END;
    IF OLD.updated_at IS DISTINCT FROM v_expected_ts THEN
      RAISE EXCEPTION 'Stale edit conflict: row updated_at changed'
        USING ERRCODE = '40001';
    END IF;
  END IF;

  -- Strictly advance updated_at on every update (even within the same microsecond)
  NEW.updated_at := GREATEST(clock_timestamp(), OLD.updated_at + interval '1 microsecond');
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_tray_tag_registry_guard_identity ON public.tray_tag_registry;
DROP TRIGGER IF EXISTS trg_tray_tag_registry_z_guard_identity ON public.tray_tag_registry;
-- Fire after trg_tray_tag_registry_updated_at so its now() cannot undo the version increment.
CREATE TRIGGER trg_tray_tag_registry_z_guard_identity
  BEFORE INSERT OR UPDATE ON public.tray_tag_registry
  FOR EACH ROW
  EXECUTE FUNCTION public.tray_tag_registry_guard_identity();

-- ── 4. RLS & least-privilege grants via caller-scoped public.tray_local_access ──
-- Uses existing public.tray_local_access (no direct SELECT grant on public.connections).
-- Reads require can_read = true; writes require BOTH can_read = true AND can_write = true on the same access row.
-- DELETE and anonymous access are explicitly denied.
REVOKE ALL ON TABLE public.tray_source_models FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.tray_source_models TO authenticated;

DROP POLICY IF EXISTS "tray_source_models_select_authorized" ON public.tray_source_models;
CREATE POLICY "tray_source_models_select_authorized"
  ON public.tray_source_models
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.tray_local_access tla
      WHERE tla.project_code = tray_source_models.project_code
        AND tla.can_read = true
    )
  );

DROP POLICY IF EXISTS "tray_source_models_insert_authorized" ON public.tray_source_models;
CREATE POLICY "tray_source_models_insert_authorized"
  ON public.tray_source_models
  FOR INSERT
  TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public.tray_local_access tla
      WHERE tla.project_code = tray_source_models.project_code
        AND tla.can_read = true
        AND tla.can_write = true
    )
  );

DROP POLICY IF EXISTS "tray_source_models_update_authorized" ON public.tray_source_models;
CREATE POLICY "tray_source_models_update_authorized"
  ON public.tray_source_models
  FOR UPDATE
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.tray_local_access tla
      WHERE tla.project_code = tray_source_models.project_code
        AND tla.can_read = true
        AND tla.can_write = true
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public.tray_local_access tla
      WHERE tla.project_code = tray_source_models.project_code
        AND tla.can_read = true
        AND tla.can_write = true
    )
  );

ALTER TABLE public.tray_tag_registry ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.tray_tag_registry FROM PUBLIC, anon, authenticated;
-- Direct DELETE is permanently revoked from authenticated clients to retire tag-based deletes.
GRANT SELECT, INSERT, UPDATE ON TABLE public.tray_tag_registry TO authenticated;

-- Explicitly remove obsolete legacy policies captured in snapshot above (never blanket-drop)
DROP POLICY IF EXISTS "tray_member_read" ON public.tray_tag_registry;
DROP POLICY IF EXISTS "tray_member_write" ON public.tray_tag_registry;
DROP POLICY IF EXISTS "tray_member_update" ON public.tray_tag_registry;
DROP POLICY IF EXISTS "tray_member_delete" ON public.tray_tag_registry;
DROP POLICY IF EXISTS "tray_tag_registry_delete_authorized" ON public.tray_tag_registry;

DROP POLICY IF EXISTS "tray_tag_registry_select_authorized" ON public.tray_tag_registry;
CREATE POLICY "tray_tag_registry_select_authorized"
  ON public.tray_tag_registry
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.tray_local_access tla
      WHERE tla.project_code = tray_tag_registry.project_code
        AND tla.can_read = true
    )
  );

DROP POLICY IF EXISTS "tray_tag_registry_insert_authorized" ON public.tray_tag_registry;
CREATE POLICY "tray_tag_registry_insert_authorized"
  ON public.tray_tag_registry
  FOR INSERT
  TO authenticated
  WITH CHECK (
    source_model_id IS NOT NULL
    AND ifc_global_id IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.tray_local_access tla
      WHERE tla.project_code = tray_tag_registry.project_code
        AND tla.can_read = true
        AND tla.can_write = true
    )
  );

DROP POLICY IF EXISTS "tray_tag_registry_update_authorized" ON public.tray_tag_registry;
CREATE POLICY "tray_tag_registry_update_authorized"
  ON public.tray_tag_registry
  FOR UPDATE
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.tray_local_access tla
      WHERE tla.project_code = tray_tag_registry.project_code
        AND tla.can_read = true
        AND tla.can_write = true
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public.tray_local_access tla
      WHERE tla.project_code = tray_tag_registry.project_code
        AND tla.can_read = true
        AND tla.can_write = true
    )
  );

-- ── 4b. Atomic single-transaction batch write RPC (SECURITY INVOKER preserves RLS) ──
-- Validates the ENTIRE batch before writing. Requires strictly ONE mode per row:
--   - insert_only = true (and expected_updated_at NULL): INSERT without overwrite
--   - expected_updated_at set (and insert_only = false/NULL): atomic conditional UPDATE
-- Rolls back the entire batch on any validation error, duplicate key (23505), or stale edit (40001).
CREATE OR REPLACE FUNCTION public.tray_registry_apply_batch(
  p_project_code text,
  p_source_model_id uuid,
  p_updated_by text,
  p_rows jsonb
)
RETURNS TABLE (
  id uuid,
  source_model_id uuid,
  ifc_global_id text,
  unique_tag text,
  sub_tipo text,
  tension text,
  esc_acc text,
  updated_at timestamptz
)
LANGUAGE plpgsql
SECURITY INVOKER
AS $$
DECLARE
  v_idx integer := 0;
  v_row jsonb;
  v_gid text;
  v_tag text;
  v_norm_tag text;
  v_sub_tipo text;
  v_tension text;
  v_esc_acc text;
  v_has_insert_only boolean;
  v_insert_only boolean;
  v_expected_raw text;
  v_expected_ts timestamptz;
  v_seen_gids text[] := ARRAY[]::text[];
  v_seen_tags text[] := ARRAY[]::text[];
  v_saved public.tray_tag_registry%ROWTYPE;
BEGIN
  IF p_project_code IS NULL OR btrim(p_project_code) = '' THEN
    RAISE EXCEPTION 'p_project_code is required' USING ERRCODE = '22023';
  END IF;
  IF p_source_model_id IS NULL THEN
    RAISE EXCEPTION 'p_source_model_id is required' USING ERRCODE = '22023';
  END IF;
  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' THEN
    RAISE EXCEPTION 'p_rows must be a JSON array' USING ERRCODE = '22023';
  END IF;

  -- Explicit caller-scoped authorization check for authenticated callers (requires both can_read and can_write on same row)
  IF current_user = 'authenticated' THEN
    IF NOT EXISTS (
      SELECT 1
      FROM public.tray_local_access tla
      WHERE tla.project_code = p_project_code
        AND tla.can_read = true
        AND tla.can_write = true
    ) THEN
      RAISE EXCEPTION 'Insufficient project write permissions' USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Verify source_model_id belongs to p_project_code (respects RLS under SECURITY INVOKER)
  IF NOT EXISTS (
    SELECT 1 FROM public.tray_source_models s
    WHERE s.project_code = p_project_code AND s.id = p_source_model_id
  ) THEN
    RAISE EXCEPTION 'Source model does not belong to authorized project' USING ERRCODE = '42501';
  END IF;

  -- Pass 1: Validate the ENTIRE batch before writing anything
  FOR v_row IN SELECT * FROM jsonb_array_elements(p_rows)
  LOOP
    v_idx := v_idx + 1;
    IF jsonb_typeof(v_row) <> 'object' THEN
      RAISE EXCEPTION 'Row % must be a JSON object', v_idx USING ERRCODE = '22023';
    END IF;

    v_gid := COALESCE(v_row->>'ifc_global_id', '');
    IF v_gid !~ '^[0-3][0-9A-Za-z_$]{21}$' THEN
      RAISE EXCEPTION 'Row %: malformed IFC GlobalId "%"', v_idx, v_gid USING ERRCODE = '22023';
    END IF;
    IF v_gid = ANY(v_seen_gids) THEN
      RAISE EXCEPTION 'Row %: duplicate IFC GlobalId "%" in batch', v_idx, v_gid USING ERRCODE = '22023';
    END IF;
    v_seen_gids := array_append(v_seen_gids, v_gid);

    v_tag := NULLIF(btrim(COALESCE(v_row->>'unique_tag', '')), '');
    IF v_tag IS NOT NULL THEN
      v_norm_tag := upper(v_tag);
      IF v_norm_tag = ANY(v_seen_tags) THEN
        RAISE EXCEPTION 'Row %: duplicate UNIQUE TAG "%" in batch', v_idx, v_tag USING ERRCODE = '22023';
      END IF;
      v_seen_tags := array_append(v_seen_tags, v_norm_tag);
    END IF;

    v_has_insert_only := (v_row ? 'insert_only') AND jsonb_typeof(v_row->'insert_only') <> 'null';
    IF v_has_insert_only AND jsonb_typeof(v_row->'insert_only') <> 'boolean' THEN
      RAISE EXCEPTION 'Row % (%): insert_only must be boolean', v_idx, v_gid USING ERRCODE = '22023';
    END IF;
    v_insert_only := COALESCE((v_row->>'insert_only')::boolean, false);

    v_expected_raw := NULLIF(btrim(COALESCE(v_row->>'expected_updated_at', '')), '');
    IF v_insert_only AND v_expected_raw IS NOT NULL THEN
      RAISE EXCEPTION 'Row % (%): cannot specify both insert_only and expected_updated_at', v_idx, v_gid
        USING ERRCODE = '22023';
    END IF;
    IF NOT v_insert_only AND v_expected_raw IS NULL THEN
      RAISE EXCEPTION 'Row % (%): must specify either insert_only=true or expected_updated_at', v_idx, v_gid
        USING ERRCODE = '22023';
    END IF;
    IF v_expected_raw IS NOT NULL THEN
      BEGIN
        v_expected_ts := v_expected_raw::timestamptz;
      EXCEPTION WHEN invalid_text_representation OR datetime_field_overflow THEN
        RAISE EXCEPTION 'Row % (%): malformed expected_updated_at "%"', v_idx, v_gid, v_expected_raw
          USING ERRCODE = '22023';
      END;
    END IF;
  END LOOP;

  -- Pass 2: Execute writes atomically within this transaction
  FOR v_row IN SELECT * FROM jsonb_array_elements(p_rows)
  LOOP
    v_gid := v_row->>'ifc_global_id';
    v_tag := NULLIF(btrim(COALESCE(v_row->>'unique_tag', '')), '');
    v_sub_tipo := btrim(COALESCE(v_row->>'sub_tipo', ''));
    v_tension := btrim(COALESCE(v_row->>'tension', ''));
    v_esc_acc := btrim(COALESCE(v_row->>'esc_acc', ''));
    v_insert_only := COALESCE((v_row->>'insert_only')::boolean, false);

    IF v_insert_only THEN
      -- Insert strictly without overwrite (concurrent insert raises 23505 -> 409)
      INSERT INTO public.tray_tag_registry (
        project_code, source_model_id, ifc_global_id,
        unique_tag, sub_tipo, tension, esc_acc, updated_by
      )
      VALUES (
        p_project_code, p_source_model_id, v_gid,
        v_tag, v_sub_tipo, v_tension, v_esc_acc, COALESCE(NULLIF(btrim(p_updated_by), ''), current_user)
      )
      RETURNING * INTO v_saved;
    ELSE
      v_expected_ts := (v_row->>'expected_updated_at')::timestamptz;
      PERFORM set_config('app.expected_updated_at', v_expected_ts::text, true);
      UPDATE public.tray_tag_registry AS t
      SET unique_tag = v_tag,
          sub_tipo   = v_sub_tipo,
          tension    = v_tension,
          esc_acc    = v_esc_acc,
          updated_by = COALESCE(NULLIF(btrim(p_updated_by), ''), current_user)
      WHERE t.project_code = p_project_code
        AND t.source_model_id = p_source_model_id
        AND t.ifc_global_id = v_gid
        AND t.updated_at = v_expected_ts
      RETURNING * INTO v_saved;
      -- Check UPDATE before PERFORM changes FOUND. Exceptions roll back the local setting.
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Stale edit conflict on %: row missing or updated_at mismatch. Refresh before retrying.', v_gid
          USING ERRCODE = '40001';
      END IF;
      PERFORM set_config('app.expected_updated_at', '', true);
    END IF;

    id := v_saved.id;
    source_model_id := v_saved.source_model_id;
    ifc_global_id := v_saved.ifc_global_id;
    unique_tag := v_saved.unique_tag;
    sub_tipo := v_saved.sub_tipo;
    tension := v_saved.tension;
    esc_acc := v_saved.esc_acc;
    updated_at := v_saved.updated_at;
    RETURN NEXT;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.tray_registry_apply_batch(text, uuid, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.tray_registry_apply_batch(text, uuid, text, jsonb) TO authenticated;

-- ── 5. Dry-run legacy backfill preview & explicit 1:1 binding helper ───────────
-- Candidates JSON format: [{"unique_tag":"PT4.02.04","ifc_global_id":"1fLomI4lnAzhimhd8JyB$v"}, ...]
CREATE OR REPLACE FUNCTION public.preview_legacy_tag_backfill(
  p_project_code text,
  p_source_model_id uuid,
  p_candidates jsonb
)
RETURNS TABLE (
  registry_id uuid,
  existing_unique_tag text,
  candidate_ifc_global_id text,
  status text,
  detail text
)
LANGUAGE sql
STABLE
SECURITY INVOKER
AS $$
  WITH raw_cand AS (
    SELECT
      upper(btrim(c->>'unique_tag')) AS norm_tag,
      c->>'ifc_global_id' AS gid
    FROM jsonb_array_elements(COALESCE(p_candidates, '[]'::jsonb)) c
    WHERE btrim(COALESCE(c->>'unique_tag', '')) <> ''
  ),
  cand_stats AS (
    SELECT
      norm_tag,
      count(*) AS tag_cnt,
      min(gid) AS gid
    FROM raw_cand
    GROUP BY norm_tag
  ),
  gid_stats AS (
    SELECT gid, count(*) AS gid_cnt
    FROM raw_cand
    GROUP BY gid
  )
  SELECT
    r.id AS registry_id,
    r.unique_tag AS existing_unique_tag,
    cs.gid AS candidate_ifc_global_id,
    CASE
      WHEN r.source_model_id IS NOT NULL THEN 'already_bound'
      WHEN cs.norm_tag IS NULL THEN 'unmatched'
      WHEN cs.tag_cnt > 1 THEN 'ambiguous_tag'
      WHEN gs.gid_cnt > 1 THEN 'ambiguous_global_id'
      WHEN cs.gid IS NULL OR cs.gid !~ '^[0-3][0-9A-Za-z_$]{21}$' THEN 'invalid_global_id'
      WHEN EXISTS (
        SELECT 1 FROM public.tray_tag_registry ex
        WHERE ex.project_code = p_project_code
          AND ex.source_model_id = p_source_model_id
          AND ex.ifc_global_id = cs.gid
      ) THEN 'conflict_existing_global_id'
      ELSE 'ready'
    END AS status,
    CASE
      WHEN r.source_model_id IS NOT NULL THEN 'Row already has a bound source_model_id'
      WHEN cs.norm_tag IS NULL THEN 'No candidate matched normalized unique_tag'
      WHEN cs.tag_cnt > 1 THEN 'Multiple candidates share this normalized unique_tag'
      WHEN gs.gid_cnt > 1 THEN 'Multiple candidates share this ifc_global_id'
      WHEN cs.gid IS NULL OR cs.gid !~ '^[0-3][0-9A-Za-z_$]{21}$' THEN 'Malformed 22-char IFC GlobalId'
      WHEN EXISTS (
        SELECT 1 FROM public.tray_tag_registry ex
        WHERE ex.project_code = p_project_code
          AND ex.source_model_id = p_source_model_id
          AND ex.ifc_global_id = cs.gid
      ) THEN 'Target (source_model_id, ifc_global_id) already exists'
      ELSE '1:1 candidate ready for explicit binding'
    END AS detail
  FROM public.tray_tag_registry r
  LEFT JOIN cand_stats cs ON cs.norm_tag = upper(btrim(r.unique_tag))
  LEFT JOIN gid_stats gs ON gs.gid = cs.gid
  WHERE r.project_code = p_project_code
    AND (
      current_user <> 'authenticated'
      OR EXISTS (
        SELECT 1 FROM public.tray_local_access tla
        WHERE tla.project_code = p_project_code
          AND tla.can_read = true
      )
    )
  ORDER BY r.unique_tag NULLS LAST;
$$;

REVOKE ALL ON FUNCTION public.preview_legacy_tag_backfill(text, uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.preview_legacy_tag_backfill(text, uuid, jsonb) TO authenticated;

COMMIT;
