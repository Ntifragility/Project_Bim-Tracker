-- supabase/migrations/202612260002_globalid_sync_optional_unique_tag.sql
-- Versioned additive migration for Tray Engineering Tag Registry:
--   1. public.tray_source_models — project-scoped logical source model registry (UUID per logical model)
--   2. public.tray_tag_registry  — GlobalId-scoped identity (project_code, source_model_id, ifc_global_id)
--                                  with optional nullable unique_tag (project-wide unique when non-NULL)
--   3. Immutability + new-write identity guard trigger
--   4. RLS policies deriving project authorization from public.connections + public.memberships
--   5. Safe dry-run & explicitly-approved 1:1 legacy tag-only backfill helpers
--
-- Deployment order:
--   1) Snapshot rows, grants, and policies in staging first.
--   2) Apply this migration.
--   3) Deploy updated supabase/functions/tray-registry-gateway/index.ts.
--   4) Deploy updated client app.
--   5) Once all legacy tag-only rows are bound via backfill, run Phase 2 NOT NULL tightening.

BEGIN;

-- ── 0. Pre-flight data integrity audit (stop on conflicts) ─────────────────────
DO $$
DECLARE
  v_blank_count integer;
  v_collision_count integer;
BEGIN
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

-- ── 3. Identity immutability & cutover guard trigger ───────────────────────────
CREATE OR REPLACE FUNCTION public.tray_tag_registry_guard_identity()
RETURNS trigger
LANGUAGE plpgsql
AS $$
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

  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_tray_tag_registry_guard_identity ON public.tray_tag_registry;
CREATE TRIGGER trg_tray_tag_registry_guard_identity
  BEFORE INSERT OR UPDATE ON public.tray_tag_registry
  FOR EACH ROW
  EXECUTE FUNCTION public.tray_tag_registry_guard_identity();

-- ── 4. RLS & least-privilege grants (derived from connections + memberships) ───
REVOKE ALL ON TABLE public.tray_source_models FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.tray_source_models TO authenticated;

DROP POLICY IF EXISTS "tray_source_models_select_authorized" ON public.tray_source_models;
CREATE POLICY "tray_source_models_select_authorized"
  ON public.tray_source_models
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.connections c
      JOIN public.memberships m ON m.connection_id = c.id
      WHERE m.user_id = auth.uid()
        AND c.project_code = tray_source_models.project_code
        AND m.can_read = true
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
      FROM public.connections c
      JOIN public.memberships m ON m.connection_id = c.id
      WHERE m.user_id = auth.uid()
        AND c.project_code = tray_source_models.project_code
        AND m.can_write = true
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
      FROM public.connections c
      JOIN public.memberships m ON m.connection_id = c.id
      WHERE m.user_id = auth.uid()
        AND c.project_code = tray_source_models.project_code
        AND m.can_write = true
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public.connections c
      JOIN public.memberships m ON m.connection_id = c.id
      WHERE m.user_id = auth.uid()
        AND c.project_code = tray_source_models.project_code
        AND m.can_write = true
    )
  );

ALTER TABLE public.tray_tag_registry ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.tray_tag_registry FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.tray_tag_registry TO authenticated;

DROP POLICY IF EXISTS "tray_tag_registry_select_authorized" ON public.tray_tag_registry;
CREATE POLICY "tray_tag_registry_select_authorized"
  ON public.tray_tag_registry
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.connections c
      JOIN public.memberships m ON m.connection_id = c.id
      WHERE m.user_id = auth.uid()
        AND c.project_code = tray_tag_registry.project_code
        AND m.can_read = true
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
      FROM public.connections c
      JOIN public.memberships m ON m.connection_id = c.id
      WHERE m.user_id = auth.uid()
        AND c.project_code = tray_tag_registry.project_code
        AND m.can_write = true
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
      FROM public.connections c
      JOIN public.memberships m ON m.connection_id = c.id
      WHERE m.user_id = auth.uid()
        AND c.project_code = tray_tag_registry.project_code
        AND m.can_write = true
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public.connections c
      JOIN public.memberships m ON m.connection_id = c.id
      WHERE m.user_id = auth.uid()
        AND c.project_code = tray_tag_registry.project_code
        AND m.can_write = true
    )
  );

DROP POLICY IF EXISTS "tray_tag_registry_delete_authorized" ON public.tray_tag_registry;
CREATE POLICY "tray_tag_registry_delete_authorized"
  ON public.tray_tag_registry
  FOR DELETE
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.connections c
      JOIN public.memberships m ON m.connection_id = c.id
      WHERE m.user_id = auth.uid()
        AND c.project_code = tray_tag_registry.project_code
        AND m.can_write = true
    )
  );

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
  ORDER BY r.unique_tag NULLS LAST;
$$;

COMMIT;
