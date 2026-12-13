-- Required Tests: any staff member can unlock a locked list again (owner, 13 Dec 2026: "non-admin ke liye bhi
-- ye button rehne do"). Takes back 20261213120000_required_tests_unlock_admin_only.sql.

DROP TRIGGER IF EXISTS aa_required_test_lists_unlock_guard ON public.is_code_required_test_lists;
DROP FUNCTION IF EXISTS public.required_test_lists_unlock_guard();
