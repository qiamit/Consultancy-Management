-- Email Assistant (owner, 4 Dec 2026): the mailbox connector moves out of QE Assistant into its own mail screen.
-- Two more settings on the same row: the name shown to recipients ("Quality Engineering <info@…>") and the
-- signature added to a new mail. Same table, same own-row RLS; only the column grants are widened.

SET LOCAL lock_timeout = '5s';

ALTER TABLE public.assistant_mail_accounts
  ADD COLUMN IF NOT EXISTS display_name text CHECK (display_name IS NULL OR length(display_name) <= 120),
  ADD COLUMN IF NOT EXISTS signature text CHECK (signature IS NULL OR length(signature) <= 4000);

GRANT INSERT (display_name, signature) ON public.assistant_mail_accounts TO authenticated;
GRANT UPDATE (display_name, signature) ON public.assistant_mail_accounts TO authenticated;
