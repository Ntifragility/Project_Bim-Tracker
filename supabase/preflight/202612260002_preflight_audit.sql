-- supabase/preflight/202612260002_preflight_audit.sql
-- STANDALONE READ-ONLY PREFLIGHT AUDIT FOR 202612260002_globalid_sync_optional_unique_tag.sql
--
-- SAFETY:
--   - 100% READ-ONLY (SELECT queries only). Never modifies schema, grants, policies, or rows.
--   - Never auto-cleans blank tags, never resolves duplicates, never invents identifiers.
--   - Run this in the Supabase SQL Editor against the registry database BEFORE applying
--     202612260002_globalid_sync_optional_unique_tag.sql in staging or production.
--   - Review every result set and save a sanitized copy as pre-migration evidence.

-- =============================================================================
-- 1. ACTUAL SCHEMA — columns of registry & central tables
-- =============================================================================
SELECT
  '1_schema_columns' AS section,
  table_schema,
  table_name,
  ordinal_position,
  column_name,
  data_type,
  udt_name,
  is_nullable,
  column_default,
  collation_name
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name IN (
    'tray_tag_registry',
    'tray_source_models',
    'connections',
    'memberships',
    'saved_sets',
    'user_viewpoints',
    'preferences'
  )
ORDER BY table_name, ordinal_position;

-- =============================================================================
-- 2. CONSTRAINTS & INDEXES on public.tray_tag_registry and public.tray_source_models
-- =============================================================================
SELECT
  '2a_constraints' AS section,
  c.relname AS table_name,
  con.conname AS constraint_name,
  con.contype AS constraint_type,
  pg_get_constraintdef(con.oid) AS definition
FROM pg_constraint con
JOIN pg_class c ON c.oid = con.conrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname IN ('tray_tag_registry', 'tray_source_models')
ORDER BY c.relname, con.conname;

SELECT
  '2b_indexes' AS section,
  tablename AS table_name,
  indexname AS index_name,
  indexdef AS definition
FROM pg_indexes
WHERE schemaname = 'public'
  AND tablename IN ('tray_tag_registry', 'tray_source_models')
ORDER BY tablename, indexname;

-- =============================================================================
-- 3. GRANTS (anon, authenticated, service_role, PUBLIC)
-- =============================================================================
SELECT
  '3_table_grants' AS section,
  table_name,
  grantee,
  string_agg(privilege_type, ', ' ORDER BY privilege_type) AS privileges
FROM information_schema.role_table_grants
WHERE table_schema = 'public'
  AND table_name IN (
    'tray_tag_registry',
    'tray_source_models',
    'connections',
    'memberships',
    'saved_sets',
    'user_viewpoints',
    'preferences'
  )
GROUP BY table_name, grantee
ORDER BY table_name, grantee;

-- =============================================================================
-- 4. RLS ENABLED STATUS & POLICIES
-- =============================================================================
SELECT
  '4a_rls_status' AS section,
  c.relname AS table_name,
  c.relrowsecurity AS rls_enabled,
  c.relforcerowsecurity AS rls_forced
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relkind = 'r'
  AND c.relname IN (
    'tray_tag_registry',
    'tray_source_models',
    'connections',
    'memberships',
    'saved_sets',
    'user_viewpoints',
    'preferences'
  )
ORDER BY c.relname;

SELECT
  '4b_rls_policies' AS section,
  tablename AS table_name,
  policyname AS policy_name,
  permissive,
  roles,
  cmd,
  qual AS using_expr,
  with_check AS with_check_expr
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename IN (
    'tray_tag_registry',
    'tray_source_models',
    'connections',
    'memberships',
    'saved_sets',
    'user_viewpoints',
    'preferences'
  )
ORDER BY tablename, policyname;

-- =============================================================================
-- 5. TRIGGERS (especially updated_at timestamp triggers)
-- =============================================================================
SELECT
  '5_triggers' AS section,
  c.relname AS table_name,
  t.tgname AS trigger_name,
  t.tgenabled AS enabled_mode,
  pg_get_triggerdef(t.oid) AS definition
FROM pg_trigger t
JOIN pg_class c ON c.oid = t.tgrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND NOT t.tgisinternal
  AND c.relname IN ('tray_tag_registry', 'tray_source_models', 'saved_sets', 'user_viewpoints')
ORDER BY c.relname, t.tgname;

-- =============================================================================
-- 6. PARTIAL PRIOR MIGRATION CHECK (202612260002 objects)
-- =============================================================================
SELECT
  '6_partial_migration_check' AS section,
  check_item,
  already_present
FROM (
  SELECT 'table:public.tray_source_models' AS check_item,
    to_regclass('public.tray_source_models') IS NOT NULL AS already_present
  UNION ALL
  SELECT 'column:tray_tag_registry.source_model_id',
    EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'tray_tag_registry' AND column_name = 'source_model_id'
    )
  UNION ALL
  SELECT 'column:tray_tag_registry.ifc_global_id',
    EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'tray_tag_registry' AND column_name = 'ifc_global_id'
    )
  UNION ALL
  SELECT 'constraint:tray_source_fk',
    EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'tray_source_fk')
  UNION ALL
  SELECT 'constraint:tray_identity_pair',
    EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'tray_identity_pair')
  UNION ALL
  SELECT 'constraint:tray_identity_uniq',
    EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'tray_identity_uniq')
  UNION ALL
  SELECT 'constraint:tray_tag_nonblank',
    EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'tray_tag_nonblank')
  UNION ALL
  SELECT 'index:tray_tag_normalized_uniq',
    EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'tray_tag_normalized_uniq')
  UNION ALL
  SELECT 'function:public.tray_tag_registry_guard_identity',
    EXISTS (
      SELECT 1 FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname = 'tray_tag_registry_guard_identity'
    )
  UNION ALL
  SELECT 'function:public.tray_registry_apply_batch',
    EXISTS (
      SELECT 1 FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname = 'tray_registry_apply_batch'
    )
  UNION ALL
  SELECT 'function:public.preview_legacy_tag_backfill',
    EXISTS (
      SELECT 1 FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname = 'preview_legacy_tag_backfill'
    )
) checks
ORDER BY check_item;

-- =============================================================================
-- 7. PROJECT-TO-CONNECTION MAPPINGS & COUNTS BY PROJECT
-- =============================================================================
SELECT
  '7a_counts_by_project' AS section,
  project_code,
  count(*) AS total_rows,
  count(*) FILTER (WHERE unique_tag IS NULL) AS null_tag_rows,
  count(*) FILTER (WHERE unique_tag IS NOT NULL AND btrim(unique_tag) = '') AS blank_whitespace_tag_rows,
  count(*) FILTER (WHERE unique_tag IS NOT NULL AND unique_tag <> btrim(unique_tag)) AS untrimmed_tag_rows,
  min(updated_at) AS min_updated_at,
  max(updated_at) AS max_updated_at
FROM public.tray_tag_registry
GROUP BY project_code
ORDER BY project_code;

-- Compare registry project_codes against central connections (only meaningful when connections table exists in this DB)
SELECT
  '7b_project_connection_mapping' AS section,
  r.project_code,
  r.registry_row_count,
  COALESCE(c.connection_count, 0) AS matching_connections,
  CASE
    WHEN COALESCE(c.connection_count, 0) = 0 THEN 'UNMAPPED_PROJECT_CODE'
    ELSE 'OK'
  END AS mapping_status
FROM (
  SELECT project_code, count(*) AS registry_row_count
  FROM public.tray_tag_registry
  GROUP BY project_code
) r
LEFT JOIN (
  SELECT project_code, count(*) AS connection_count
  FROM public.connections
  GROUP BY project_code
) c ON c.project_code = r.project_code
ORDER BY r.project_code;

-- =============================================================================
-- 8. NULL, BLANK, WHITESPACE-ONLY & UNTRIMMED TAG AUDIT (detail)
-- =============================================================================
SELECT
  '8_blank_or_untrimmed_tags' AS section,
  id,
  project_code,
  unique_tag,
  length(unique_tag) AS raw_len,
  length(btrim(unique_tag)) AS trimmed_len,
  CASE
    WHEN unique_tag IS NULL THEN 'NULL_TAG'
    WHEN btrim(unique_tag) = '' THEN 'BLANK_OR_WHITESPACE_ONLY_BLOCKER'
    WHEN unique_tag <> btrim(unique_tag) THEN 'LEADING_OR_TRAILING_WHITESPACE'
  END AS issue_kind,
  updated_at
FROM public.tray_tag_registry
WHERE unique_tag IS NULL
   OR btrim(unique_tag) = ''
   OR unique_tag <> btrim(unique_tag)
ORDER BY project_code, id
LIMIT 200;

-- =============================================================================
-- 9. NORMALIZED DUPLICATE UNIQUE TAG AUDIT (project_code + upper(btrim(unique_tag)))
--    Any row returned here WILL ABORT 202612260002 until resolved explicitly.
-- =============================================================================
SELECT
  '9_normalized_tag_duplicates' AS section,
  project_code,
  upper(btrim(unique_tag)) AS normalized_tag,
  count(*) AS duplicate_count,
  array_agg(id ORDER BY updated_at DESC, id) AS colliding_ids,
  array_agg(unique_tag ORDER BY updated_at DESC, id) AS raw_tags
FROM public.tray_tag_registry
WHERE unique_tag IS NOT NULL
GROUP BY project_code, upper(btrim(unique_tag))
HAVING count(*) > 1
ORDER BY project_code, normalized_tag;

-- =============================================================================
-- 10. SAVED SETS & PREFERENCES HEALTH SNAPSHOT (202612260001 baseline intact)
-- =============================================================================
SELECT
  '10_user_state_counts' AS section,
  'saved_sets' AS table_name,
  count(*) AS row_count
FROM public.saved_sets
UNION ALL
SELECT
  '10_user_state_counts',
  'user_viewpoints',
  count(*)
FROM public.user_viewpoints
UNION ALL
SELECT
  '10_user_state_counts',
  'preferences',
  count(*)
FROM public.preferences;

-- =============================================================================
-- 11. CALLER-SCOPED VIEW AUDIT: public.tray_local_access
--     Verifies view existence, definition (auth.uid() caller isolation),
--     required columns (id, project_code, can_read, can_write), and grants.
-- =============================================================================
SELECT
  '11a_tray_local_access_view' AS section,
  c.relname AS view_name,
  pg_get_userbyid(c.relowner) AS owner_role,
  c.reloptions AS view_options,
  pg_get_viewdef(c.oid, true) AS view_definition,
  (pg_get_viewdef(c.oid, true) ~* 'auth\.uid\(\)') AS references_auth_uid
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname = 'tray_local_access'
  AND c.relkind IN ('v', 'm');

SELECT
  '11b_tray_local_access_columns' AS section,
  ordinal_position,
  column_name,
  data_type,
  udt_name,
  is_nullable
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'tray_local_access'
ORDER BY ordinal_position;

SELECT
  '11c_tray_local_access_grants' AS section,
  table_name,
  grantee,
  string_agg(privilege_type, ', ' ORDER BY privilege_type) AS privileges
FROM information_schema.role_table_grants
WHERE table_schema = 'public'
  AND table_name = 'tray_local_access'
GROUP BY table_name, grantee
ORDER BY grantee;

-- =============================================================================
-- 12. UNEXPECTED RLS POLICIES CHECK (202612260002 fails closed if any row appears)
-- =============================================================================
SELECT
  '12_unexpected_rls_policies' AS section,
  tablename AS table_name,
  policyname AS policy_name,
  cmd,
  roles,
  qual AS using_expr,
  with_check AS with_check_expr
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
ORDER BY tablename, policyname;
