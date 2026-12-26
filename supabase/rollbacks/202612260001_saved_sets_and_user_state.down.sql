-- supabase/rollbacks/202612260001_saved_sets_and_user_state.down.sql
-- Manual destructive rollback for 202612260001_saved_sets_and_user_state.sql.
-- Does NOT restore browser localStorage writes.

DROP TRIGGER IF EXISTS trg_saved_sets_guard_update ON public.saved_sets;
DROP FUNCTION IF EXISTS public.saved_sets_guard_update();
DROP TABLE IF EXISTS public.saved_sets;
DROP TABLE IF EXISTS public.user_viewpoints;

ALTER TABLE public.preferences
  DROP COLUMN IF EXISTS ui_prefs;
