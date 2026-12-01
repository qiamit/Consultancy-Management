-- AI Settings: "Open QE Assistant for Customer Portal" (owner, 1 Dec 2026). Off by default: a Customer Portal login
-- asking QE Assistant is refused by the functions service; staff are not affected. When an admin switches it on,
-- customers get plain chat only (no database tools, no staff skills or IS remarks). The functions service reads
-- this column with the service role; admins change it in Settings → AI Settings (existing ai_settings policies).

ALTER TABLE public.ai_settings
  ADD COLUMN IF NOT EXISTS assistant_open_to_customers boolean NOT NULL DEFAULT false;
