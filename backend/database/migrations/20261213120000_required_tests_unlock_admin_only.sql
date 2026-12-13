-- Required Tests: only an admin unlocks a locked list (owner, 13 Dec 2026).
-- The list of an IS Code (test, clause, test method) is made once and locked; every Factory Test Report then picks its
-- tests from it. Until now any staff member could unlock it. Locking stays open to staff.

CREATE OR REPLACE FUNCTION public.required_test_lists_unlock_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  -- Removed with its IS Code (the foreign key's cascade): not an unlock.
  IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 THEN
    RETURN OLD;
  END IF;
  IF OLD.locked_at IS NOT NULL
     AND (TG_OP = 'DELETE' OR NEW.locked_at IS NULL)
     -- A signed-in user who is not an admin; the server's own work (no user) is not held back.
     AND auth.uid() IS NOT NULL
     AND NOT public.app_is_admin() THEN
    RAISE EXCEPTION 'Only an Admin Can Unlock a Locked Required Tests List.';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS aa_required_test_lists_unlock_guard ON public.is_code_required_test_lists;
CREATE TRIGGER aa_required_test_lists_unlock_guard
  BEFORE UPDATE OR DELETE ON public.is_code_required_test_lists
  FOR EACH ROW EXECUTE FUNCTION public.required_test_lists_unlock_guard();
