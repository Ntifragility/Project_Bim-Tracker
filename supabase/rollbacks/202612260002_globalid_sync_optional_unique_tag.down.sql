-- supabase/rollbacks/202612260002_globalid_sync_optional_unique_tag.down.sql
-- SAFE RECOVERY SCRIPT for 202612260002_globalid_sync_optional_unique_tag.sql
--
-- IMPORTANT SAFETY RULES:
--   1. Never blindly restore NOT NULL on public.tray_tag_registry.unique_tag
--      if any untagged (unique_tag IS NULL) rows have been saved.
--   2. Never discard or delete untagged / GlobalId-bound rows during rollback.
--   3. Pause client writes first, preserve all new rows, and roll back gateway/client
--      before evaluating whether any schema objects can be removed.

BEGIN;

-- 1. Pause writes from authenticated clients immediately while preserving read access
REVOKE INSERT, UPDATE, DELETE ON TABLE public.tray_tag_registry FROM authenticated;
REVOKE INSERT, UPDATE ON TABLE public.tray_source_models FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.tray_registry_apply_batch(text, uuid, text, jsonb) FROM authenticated;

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

INSERT INTO public.tray_tag_registry_rollback_archive (
  id, project_code, source_model_id, ifc_global_id, unique_tag,
  sub_tipo, tension, esc_acc, updated_by, updated_at
)
SELECT
  id, project_code, source_model_id, ifc_global_id, unique_tag,
  sub_tipo, tension, esc_acc, updated_by, updated_at
FROM public.tray_tag_registry
WHERE source_model_id IS NOT NULL OR unique_tag IS NULL;

-- 3. Remove backfill preview helper (non-destructive)
DROP FUNCTION IF EXISTS public.preview_legacy_tag_backfill(text, uuid, jsonb);

-- 4. Keep columns (source_model_id, ifc_global_id) and nullable unique_tag in place
--    so zero untagged or GlobalId-bound engineering data is ever lost.
--    Only after an operator manually verifies archive completeness and rolls back
--    the Edge Function + client should writes be re-enabled.

COMMIT;
