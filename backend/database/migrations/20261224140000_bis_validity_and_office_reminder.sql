-- 1) BIS gives 5 years only when a renewal is done (seen in the Manak list of all licences, 23 Dec 2026: licences that
--    were not renewed keep their old date and turn to Deferred the day after it). So a new validity 5 years ahead means
--    that this year's renewal is done, and the next one falls one year after it: the validity less 4 years.
--    Until now the yearly date stayed on the renewal before, and a renewed licence was shown as late.
-- 2) A daily email to the office about the yearly renewals (functions service, officeRenewalReminder.mjs). It is apart
--    from the emails to clients: its own switch, its own addresses, off until an admin turns it on.

-- The yearly date after the validity of a licence was changed by hand, by an import or by the old web app; also of a
-- new licence (no old dates).
CREATE OR REPLACE FUNCTION public.bis_yearly_date_after_validity(
  p_old_validity date, p_old_due date, p_new_validity date, p_today date
)
RETURNS date
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  WITH five AS (
    -- The first yearly renewal inside a 5-year validity. More than 5 years after an open renewal window (90 days, and a
    -- few days to spare) is a typing mistake: it must not switch the reminders off for years.
    SELECT CASE WHEN p_new_validity <= (p_today + interval '5 years')::date + 100
                THEN (p_new_validity - interval '4 years')::date END AS first_due
  )
  SELECT CASE
    WHEN p_new_validity IS NULL THEN NULL
    -- Only the day or month was corrected: the same year's renewal stays open.
    WHEN p_old_due IS NOT NULL AND p_new_validity BETWEEN p_old_validity - 180 AND p_old_validity + 180
      THEN public.bis_first_anniversary(p_new_validity, p_old_due - 180)
    -- One to three years more on a licence that had to be renewed on its validity date: that renewal is done.
    WHEN p_old_due = p_old_validity AND p_new_validity > p_old_validity
         AND p_new_validity < (p_old_validity + interval '4 years')::date - 30
      THEN public.bis_first_anniversary(p_new_validity, greatest(p_today, p_old_due + 1))
    -- A yearly renewal inside the new validity that is late but can still be done stays open.
    WHEN p_old_due < p_today AND p_old_due >= p_today - 90 AND p_old_due >= five.first_due
         AND public.bis_first_anniversary(p_new_validity, p_old_due) = p_old_due
      THEN p_old_due
    ELSE public.bis_first_anniversary(p_new_validity, greatest(p_today, five.first_due))
  END
  FROM five;
$$;

CREATE OR REPLACE FUNCTION public.bis_projects_yearly_renewal()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_today date := (now() AT TIME ZONE 'Asia/Kolkata')::date;
BEGIN
  IF NEW.license_validity_date IS NULL THEN
    NEW.annual_renewal_due := NULL;
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW.license_validity_date IS DISTINCT FROM OLD.license_validity_date
       AND NEW.annual_renewal_due IS NOT DISTINCT FROM OLD.annual_renewal_due THEN
      NEW.annual_renewal_due := public.bis_yearly_date_after_validity(
        OLD.license_validity_date, OLD.annual_renewal_due, NEW.license_validity_date, v_today);
    END IF;
  END IF;
  IF NEW.annual_renewal_due IS NULL THEN
    NEW.annual_renewal_due := public.bis_yearly_date_after_validity(NULL, NULL, NEW.license_validity_date, v_today);
  END IF;
  -- The last renewal before the validity ends is the validity date itself.
  IF NEW.annual_renewal_due > NEW.license_validity_date THEN
    NEW.annual_renewal_due := NEW.license_validity_date;
  END IF;
  RETURN NEW;
END;
$$;

ALTER TABLE public.bis_renewal_reminder_settings
  ADD COLUMN IF NOT EXISTS office_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS office_emails text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS office_last_run_on date;
COMMENT ON COLUMN public.bis_renewal_reminder_settings.office_emails IS
  'Who gets the daily renewal email of the office; several addresses separated by commas.';
GRANT UPDATE (office_enabled, office_emails) ON public.bis_renewal_reminder_settings TO authenticated;

-- As before: only what a person sets is history, not the date of the last run.
DROP TRIGGER IF EXISTS zz_audit_row_change ON public.bis_renewal_reminder_settings;
CREATE TRIGGER zz_audit_row_change
  AFTER INSERT OR DELETE OR UPDATE OF enabled, stages, send_hour_ist, office_enabled, office_emails ON public.bis_renewal_reminder_settings
  FOR EACH ROW EXECUTE FUNCTION public.audit_row_change();

NOTIFY pgrst, 'reload schema';
