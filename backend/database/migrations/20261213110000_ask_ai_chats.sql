-- Ask AI (Standards Library) history and feedback (owner, 13 Dec 2026).
--
-- Every question and answer of Ask AI is kept: on an IS Code (IS Files → Ask AI) with is_code_id, over the whole
-- library without it. Staff read them all, search them, and mark each answer Sahi ('right') or Galat ('wrong') with
-- the correct answer or clause. Customers never see the table. Rows are not deleted from the app: they are the test
-- list for the Standards Engine.

CREATE TABLE IF NOT EXISTS public.ask_ai_chats (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  is_code_id uuid REFERENCES public.is_codes (id) ON DELETE SET NULL,
  is_label text NOT NULL DEFAULT '',      -- 'IS 2062 (Part 1): 2025'; '' for Ask over the whole library
  asked_by uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  asked_by_name text NOT NULL DEFAULT '',
  asked_at timestamptz NOT NULL DEFAULT now(),
  question text NOT NULL,
  answer text NOT NULL,
  sources jsonb NOT NULL DEFAULT '[]'::jsonb,   -- [{relpath, name, page}]
  model text,
  with_files boolean NOT NULL DEFAULT false,    -- the user attached their own files to the question
  verdict text CHECK (verdict IN ('right', 'wrong')),
  correction text,
  verdict_by uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  verdict_at timestamptz
);

CREATE INDEX IF NOT EXISTS ask_ai_chats_code_idx ON public.ask_ai_chats (is_code_id, asked_at DESC);
CREATE INDEX IF NOT EXISTS ask_ai_chats_asked_idx ON public.ask_ai_chats (asked_at DESC);

-- Who asked, who marked, and when are set here, never taken from the browser.
CREATE OR REPLACE FUNCTION public.ask_ai_chats_stamp()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.asked_by := auth.uid();
    NEW.asked_by_name := COALESCE((SELECT p.full_name FROM public.user_profiles p WHERE p.id = auth.uid()), '');
    NEW.asked_at := now();
    NEW.verdict := NULL;
    NEW.correction := NULL;
    NEW.verdict_by := NULL;
    NEW.verdict_at := NULL;
  ELSE
    NEW.verdict_by := auth.uid();
    NEW.verdict_at := now();
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS ask_ai_chats_stamp ON public.ask_ai_chats;
CREATE TRIGGER ask_ai_chats_stamp
  BEFORE INSERT OR UPDATE OF verdict, correction ON public.ask_ai_chats
  FOR EACH ROW EXECUTE FUNCTION public.ask_ai_chats_stamp();

ALTER TABLE public.ask_ai_chats ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ask_ai_chats_staff_read ON public.ask_ai_chats;
CREATE POLICY ask_ai_chats_staff_read ON public.ask_ai_chats FOR SELECT TO authenticated
  USING (NOT (SELECT public.app_is_customer()));
DROP POLICY IF EXISTS ask_ai_chats_staff_insert ON public.ask_ai_chats;
CREATE POLICY ask_ai_chats_staff_insert ON public.ask_ai_chats FOR INSERT TO authenticated
  WITH CHECK (NOT (SELECT public.app_is_customer()));
DROP POLICY IF EXISTS ask_ai_chats_staff_mark ON public.ask_ai_chats;
CREATE POLICY ask_ai_chats_staff_mark ON public.ask_ai_chats FOR UPDATE TO authenticated
  USING (NOT (SELECT public.app_is_customer()))
  WITH CHECK (NOT (SELECT public.app_is_customer()));

REVOKE ALL ON public.ask_ai_chats FROM anon, authenticated;
GRANT SELECT, INSERT ON public.ask_ai_chats TO authenticated;
-- Only the mark can be changed afterwards: a question and its answer stay as they were.
GRANT UPDATE (verdict, correction) ON public.ask_ai_chats TO authenticated;
