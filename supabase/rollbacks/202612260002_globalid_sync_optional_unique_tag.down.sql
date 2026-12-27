-- supabase/rollbacks/202612260002_globalid_sync_optional_unique_tag.down.sql
-- SAFE RECOVERY SCRIPT for 202612260002_globalid_sync_optional_unique_tag.sql
--
-- IMPORTANT SAFETY RULES:
--   1. Never blindly restore NOT NULL on public.tray_tag_registry.unique_tag
--      if any untagged (unique_tag IS NULL) rows have been saved.
--   2. Never discard or delete untagged / GlobalId-bound rows during rollback.
--   3. Pause client writes first, preserve all new rows, remove 202612260002 policies/RPCs,
--      and restore captured prior policies and grants from
--      public.tray_registry_migration_202612260002_snapshot.

BEGIN;

-- 1. Pause writes from authenticated clients immediately while preserving read access
REVOKE INSERT, UPDATE, DELETE ON TABLE public.tray_tag_registry FROM authenticated;
REVOKE INSERT, UPDATE ON TABLE public.tray_source_models FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.tray_registry_apply_batch(text, uuid, text, jsonb) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.preview_legacy_tag_backfill(text, uuid, jsonb) FROM authenticated;

-- 2. Snapshot any newly created GlobalId / untagged rows into a durable recovery archive
CREATE TABLE IF NOT EXISTS public.tray_tag_registry_rollback_archive (
  archived_at timestamptz NOT NULL DEFAULT now(),
  id uuid,
  project_code text,
  source_model_id uuid,
  ifc_global_id text,
  unique_tag text,
  sub_tipo text,
  tension text,
  esc_acc text,
  updated_by text,
  updated_at timestamptz
);

REVOKE ALL ON TABLE public.tray_tag_registry_rollback_archive FROM PUBLIC, anon, authenticated;

INSERT INTO public.tray_tag_registry_rollback_archive (
  id, project_code, source_model_id, ifc_global_id, unique_tag,
  sub_tipo, tension, esc_acc, updated_by, updated_at
)
SELECT
  id, project_code, source_model_id, ifc_global_id, unique_tag,
  sub_tipo, tension, esc_acc, updated_by, updated_at
FROM public.tray_tag_registry
WHERE source_model_id IS NOT NULL OR unique_tag IS NULL;

-- 3. Remove 202612260002 functions, trigger, and policies (preserving all table columns and rows)
DROP TRIGGER IF EXISTS trg_tray_tag_registry_guard_identity ON public.tray_tag_registry;
DROP TRIGGER IF EXISTS trg_tray_tag_registry_z_guard_identity ON public.tray_tag_registry;
DROP FUNCTION IF EXISTS public.tray_tag_registry_guard_identity();
DROP FUNCTION IF EXISTS public.tray_registry_apply_batch(text, uuid, text, jsonb);
DROP FUNCTION IF EXISTS public.preview_legacy_tag_backfill(text, uuid, jsonb);

DROP POLICY IF EXISTS "tray_tag_registry_select_authorized" ON public.tray_tag_registry;
DROP POLICY IF EXISTS "tray_tag_registry_insert_authorized" ON public.tray_tag_registry;
DROP POLICY IF EXISTS "tray_tag_registry_update_authorized" ON public.tray_tag_registry;
DROP POLICY IF EXISTS "tray_tag_registry_delete_authorized" ON public.tray_tag_registry;
DROP POLICY IF EXISTS "tray_source_models_select_authorized" ON public.tray_source_models;
DROP POLICY IF EXISTS "tray_source_models_insert_authorized" ON public.tray_source_models;
DROP POLICY IF EXISTS "tray_source_models_update_authorized" ON public.tray_source_models;

-- 4. Restore captured prior policies and grants from public.tray_registry_migration_202612260002_snapshot
--    (Only replay after rolling back Edge Function & client; fails safely if snapshot table is absent)
DO $$
DECLARE
  v_rec record;
BEGIN
  IF to_regclass('public.tray_registry_migration_202612260002_snapshot') IS NOT NULL THEN
    -- Restore prior grants on tray_tag_registry
    FOR v_rec IN
      SELECT table_name, object_name, definition
      FROM public.tray_registry_migration_202612260002_snapshot
      WHERE kind = 'grant' AND table_name = 'tray_tag_registry'
    LOOP
      EXECUTE v_rec.definition;
    END LOOP;

    -- Restore prior policies on tray_tag_registry (idempotently dropping before recreating)
    FOR v_rec IN
      SELECT table_name, object_name, definition
      FROM public.tray_registry_migration_202612260002_snapshot
      WHERE kind = 'policy' AND table_name = 'tray_tag_registry'
    LOOP
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', v_rec.object_name, v_rec.table_name);
      EXECUTE v_rec.definition;
    END LOOP;
  END IF;
END;
$$;

-- 5. Keep columns (source_model_id, ifc_global_id) and nullable unique_tag in place
--    so zero untagged or GlobalId-bound engineering data is ever lost.

COMMIT;
