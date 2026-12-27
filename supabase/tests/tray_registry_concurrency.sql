-- Run in an isolated migrated database as an authenticated DEFAULT writer.
-- All changes are rolled back. The existing updated_at trigger must be present.
BEGIN;
DO $test$
DECLARE
  src uuid;
  gid text := '0qASY0UhL1Fv6aZVi3z9ZW';
  other_gid text := '1fLomI4lnAzhimhd8JyB$v';
  original timestamptz;
  refreshed timestamptz;
  stale jsonb;
BEGIN
  INSERT INTO public.tray_source_models(project_code,label)
  VALUES ('DEFAULT','Concurrency regression') RETURNING id INTO src;

  SELECT r.updated_at INTO STRICT original
  FROM public.tray_registry_apply_batch('DEFAULT',src,'qa',jsonb_build_array(
    jsonb_build_object('ifc_global_id',gid,'insert_only',true,'sub_tipo','600')
  )) r;

  SELECT r.updated_at INTO STRICT refreshed
  FROM public.tray_registry_apply_batch('DEFAULT',src,'qa',jsonb_build_array(
    jsonb_build_object('ifc_global_id',gid,'expected_updated_at',original,'sub_tipo','900')
  )) r;

  stale := jsonb_build_object('ifc_global_id',gid,'expected_updated_at',original,'sub_tipo','300');
  BEGIN
    PERFORM * FROM public.tray_registry_apply_batch('DEFAULT',src,'qa',jsonb_build_array(
      jsonb_build_object('ifc_global_id',other_gid,'insert_only',true), stale
    ));
    RAISE EXCEPTION 'Stale batch succeeded instead of raising 40001';
  EXCEPTION WHEN SQLSTATE '40001' THEN NULL;
  END;

  IF refreshed IS NULL OR refreshed <= original THEN
    RAISE EXCEPTION 'Registry version did not advance';
  END IF;
  IF EXISTS (SELECT FROM public.tray_tag_registry WHERE source_model_id=src AND ifc_global_id=other_gid)
    OR NOT EXISTS (SELECT FROM public.tray_tag_registry WHERE source_model_id=src
      AND ifc_global_id=gid AND sub_tipo='900' AND updated_at=refreshed) THEN
    RAISE EXCEPTION 'Conflict failed to roll back the whole batch';
  END IF;

  BEGIN
    PERFORM * FROM public.tray_registry_apply_batch('DEFAULT',src,'qa',jsonb_build_array(
      jsonb_build_object('ifc_global_id',other_gid,'expected_updated_at',refreshed)
    ));
    RAISE EXCEPTION 'Missing row did not raise 40001';
  EXCEPTION WHEN SQLSTATE '40001' THEN NULL;
  END;
END;
$test$;
ROLLBACK;
