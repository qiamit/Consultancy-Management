-- 1) The files of the old sample-failure module follow Module Access like every other bucket.
-- 2) Change history for laboratories, BIS offices, Customer Portal access and payments, and the settings that had none.

-- ---------------------------------------------------------------------------
-- 1) Bucket bis-sample-failure-files
-- ---------------------------------------------------------------------------

-- Its rules came with the old server and let every signed-in user in. Their names are not known here, so every rule
-- that names the bucket is replaced. The files belong to License Non-Conformity (same rules as bis-stop-marking-files).
DO $$
DECLARE
  p record;
BEGIN
  FOR p IN
    SELECT policyname FROM pg_policies
     WHERE schemaname = 'storage' AND tablename = 'objects'
       AND (coalesce(qual, '') || coalesce(with_check, '')) LIKE '%bis-sample-failure-files%'
  LOOP
    EXECUTE format('DROP POLICY %I ON storage.objects', p.policyname);
  END LOOP;
END $$;

UPDATE storage.buckets SET public = false WHERE id = 'bis-sample-failure-files' AND public;

CREATE POLICY bis_sample_failure_files_storage_select ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'bis-sample-failure-files' AND (SELECT public.app_can_view(VARIADIC public.app_bis_paths())));
CREATE POLICY bis_sample_failure_files_storage_insert ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'bis-sample-failure-files' AND (SELECT public.app_can_edit('/bis/stop-marking')));
CREATE POLICY bis_sample_failure_files_storage_update ON storage.objects FOR UPDATE TO authenticated
  USING (bucket_id = 'bis-sample-failure-files' AND (SELECT public.app_can_edit('/bis/stop-marking')))
  WITH CHECK (bucket_id = 'bis-sample-failure-files' AND (SELECT public.app_can_edit('/bis/stop-marking')));
CREATE POLICY bis_sample_failure_files_storage_delete ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'bis-sample-failure-files' AND (SELECT public.app_can_edit('/bis/stop-marking')));

-- ---------------------------------------------------------------------------
-- 2) Change history
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  t record;
BEGIN
  -- key: the column that names the row where there is no id column.
  FOR t IN
    SELECT * FROM (VALUES
      ('laboratories', 'id'), ('lab_accreditations', 'id'), ('accreditation_bodies', 'id'), ('bis_offices', 'id'),
      ('portal_customers', 'user_id'), ('portal_licence_access', 'project_id'), ('portal_services', 'project_id'),
      ('portal_service_payments', 'id'),
      ('gst_rates', 'id'), ('certification_schemes', 'id'), ('licence_statuses', 'id'), ('expense_categories', 'id'),
      ('sale_document_signature_defaults', 'id'), ('website_settings', 'id'), ('ai_settings', 'id'), ('ai_skills', 'id')
    ) AS v(tbl, key)
  LOOP
    IF to_regclass('public.' || t.tbl) IS NULL THEN
      RAISE NOTICE 'change history: table public.% missing, skipped', t.tbl;
      CONTINUE;
    END IF;
    EXECUTE format('DROP TRIGGER IF EXISTS zz_audit_row_change ON public.%I', t.tbl);
    EXECUTE format('CREATE TRIGGER zz_audit_row_change AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.audit_row_change(%L)', t.tbl, t.key);
  END LOOP;
END $$;

-- The reminder job writes last_run_on every day; only what a person sets is history.
DROP TRIGGER IF EXISTS zz_audit_row_change ON public.bis_renewal_reminder_settings;
CREATE TRIGGER zz_audit_row_change AFTER INSERT OR DELETE OR UPDATE OF enabled, stages, send_hour_ist ON public.bis_renewal_reminder_settings
  FOR EACH ROW EXECUTE FUNCTION public.audit_row_change();

-- The list of one part of the app (Settings → Change History), newest first.
CREATE INDEX IF NOT EXISTS audit_log_table_id_idx ON public.audit_log (table_name, id DESC);
