-- Deploy before the gateway. Null means legacy row with no saved dimensions.
BEGIN;
CREATE OR REPLACE FUNCTION public.valid_tray_dimensions(payload jsonb)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE STRICT AS $$
DECLARE d jsonb;
BEGIN
  IF jsonb_typeof(payload) <> 'object' OR payload = '{}'::jsonb
     OR payload - 'width' - 'length' <> '{}'::jsonb OR octet_length(payload::text) > 16384 THEN
    RETURN false;
  END IF;
  FOR d IN SELECT value FROM jsonb_each(payload) LOOP
    IF (jsonb_typeof(d) = 'object' AND d->>'mode' IN ('auto','property')
      AND (d->'value' = 'null'::jsonb OR (jsonb_typeof(d->'value') = 'number' AND (d->>'value')::numeric >= 0))
      AND (d->>'sourceUnit' IS NULL OR d->>'sourceUnit' IN ('mm','cm','m','in','ft'))
      AND (d->>'fallbackUnit' IS NULL OR d->>'fallbackUnit' IN ('mm','cm','m','in','ft'))
      AND ((d->>'mode' = 'auto' AND d->'source' = 'null'::jsonb) OR
        (jsonb_typeof(d->'source') = 'object'
         AND jsonb_typeof(d#>'{source,psetName}') = 'string'
         AND jsonb_typeof(d#>'{source,propertyName}') = 'string'
         AND length(btrim(d#>>'{source,psetName}')) BETWEEN 1 AND 512
         AND upper(left(btrim(d#>>'{source,psetName}'),4)) <> 'CCP_'
         AND length(btrim(d#>>'{source,propertyName}')) BETWEEN 1 AND 512
         AND d#>>'{source,origin}' IN ('instance','type','unknown')
         AND jsonb_typeof(d#>'{source,isQuantity}') = 'boolean'
         AND jsonb_typeof(d#>'{source,occurrenceIndex}') = 'number'
         AND d#>>'{source,occurrenceIndex}' ~ '^[0-9]{1,9}$'))) IS NOT TRUE THEN
      RETURN false;
    END IF;
  END LOOP;
  RETURN true;
END;
$$;
ALTER TABLE public.tray_tag_registry
  ADD COLUMN dimensions jsonb CHECK (public.valid_tray_dimensions(dimensions)),
  ADD COLUMN width_mm numeric GENERATED ALWAYS AS ((dimensions#>>'{width,value}')::numeric) STORED,
  ADD COLUMN length_m numeric GENERATED ALWAYS AS ((dimensions#>>'{length,value}')::numeric) STORED;

-- Keep the original RPC available to older clients.
CREATE OR REPLACE FUNCTION public.tray_registry_apply_batch_v2(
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
  dimensions jsonb,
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
        unique_tag, sub_tipo, tension, esc_acc, dimensions, updated_by
      )
      VALUES (
        p_project_code, p_source_model_id, v_gid,
        v_tag, v_sub_tipo, v_tension, v_esc_acc, v_row->'dimensions', COALESCE(NULLIF(btrim(p_updated_by), ''), current_user)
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
          dimensions = CASE WHEN v_row ? 'dimensions'
              THEN COALESCE(t.dimensions, '{}'::jsonb) || (v_row->'dimensions')
              ELSE t.dimensions END,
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
    dimensions := v_saved.dimensions;
    updated_at := v_saved.updated_at;
    RETURN NEXT;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.tray_registry_apply_batch_v2(text, uuid, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.tray_registry_apply_batch_v2(text, uuid, text, jsonb) TO authenticated;
COMMIT;
