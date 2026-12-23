-- BIS licences: the validity (up to 5 years) and the yearly renewal are two dates.
--   license_validity_date  the date printed on the licence ("Valid till").
--   annual_renewal_due     the next yearly renewal (production statement + fee), on the licence's own day and month.
-- The renewal lists, Daily Work, the dashboard and the reminder emails run on annual_renewal_due.
-- The old web app, which knows only the validity, keeps working: a trigger fills the yearly date.
-- Also: who handles a BIS notice, and the next action with its date on licences, applications and notices.

ALTER TABLE public.bis_projects
  ADD COLUMN IF NOT EXISTS annual_renewal_due date,
  ADD COLUMN IF NOT EXISTS next_action text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS next_action_date date;
ALTER TABLE public.bis_stop_marking_cases
  ADD COLUMN IF NOT EXISTS case_handled_by text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS next_action text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS next_action_date date;

-- The old default ('') is not one of the allowed stages, so a new row without a stage was refused.
ALTER TABLE public.bis_projects ALTER COLUMN application_stage SET DEFAULT 'Under Preparation';

COMMENT ON COLUMN public.bis_projects.annual_renewal_due IS 'Next yearly renewal of the licence; never after license_validity_date.';

CREATE INDEX IF NOT EXISTS bis_projects_annual_renewal_due_idx ON public.bis_projects (annual_renewal_due);
CREATE INDEX IF NOT EXISTS bis_projects_next_action_date_idx ON public.bis_projects (next_action_date) WHERE next_action_date IS NOT NULL;
CREATE INDEX IF NOT EXISTS bis_stop_marking_cases_next_action_date_idx ON public.bis_stop_marking_cases (next_action_date) WHERE next_action_date IS NOT NULL;

-- A notice starts with the person who handles its licence.
CREATE OR REPLACE FUNCTION public.bis_notice_handled_by()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF coalesce(NEW.case_handled_by, '') = '' AND NEW.bis_project_id IS NOT NULL THEN
    NEW.case_handled_by := coalesce((SELECT p.case_handled_by FROM public.bis_projects p WHERE p.id = NEW.bis_project_id), '');
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS bis_notice_handled_by ON public.bis_stop_marking_cases;
CREATE TRIGGER bis_notice_handled_by BEFORE INSERT ON public.bis_stop_marking_cases
  FOR EACH ROW EXECUTE FUNCTION public.bis_notice_handled_by();

ALTER TABLE public.bis_stop_marking_cases DISABLE TRIGGER bis_stop_marking_cases_touch_updated_at;
ALTER TABLE public.bis_stop_marking_cases DISABLE TRIGGER zz_audit_row_change;
UPDATE public.bis_stop_marking_cases c
   SET case_handled_by = p.case_handled_by
  FROM public.bis_projects p
 WHERE p.id = c.bis_project_id AND c.case_handled_by = '' AND p.case_handled_by <> '';
ALTER TABLE public.bis_stop_marking_cases ENABLE TRIGGER zz_audit_row_change;
ALTER TABLE public.bis_stop_marking_cases ENABLE TRIGGER bis_stop_marking_cases_touch_updated_at;

-- ---------------------------------------------------------------------------
-- The yearly date
-- ---------------------------------------------------------------------------

-- The first anniversary of the validity that is on or after p_from. A validity before p_from is returned as it is
-- (nothing is left to renew before it), so a licence that ran out keeps its own date.
CREATE OR REPLACE FUNCTION public.bis_first_anniversary(p_validity date, p_from date)
RETURNS date
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE
    WHEN p_validity IS NULL OR p_from IS NULL OR p_validity <= p_from THEN p_validity
    ELSE (
      SELECT min(d) FROM (
        SELECT (p_validity - make_interval(years => n))::date AS d
          FROM generate_series(0, extract(year FROM p_validity)::int - extract(year FROM p_from)::int) n
      ) s WHERE d >= p_from
    )
  END;
$$;

-- The yearly date after the validity of a licence was changed by hand, by an import or by the old web app.
CREATE OR REPLACE FUNCTION public.bis_yearly_date_after_validity(
  p_old_validity date, p_old_due date, p_new_validity date, p_today date
)
RETURNS date
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE
    WHEN p_new_validity IS NULL THEN NULL
    -- One year more, as a yearly renewal gives it: this year's renewal is done.
    WHEN p_old_due IS NOT NULL AND p_old_due = p_old_validity
         AND (p_new_validity - interval '1 year')::date = p_old_due THEN p_new_validity
    -- Several years more on the same day and month (BIS extends the validity to 5 years on its own):
    -- the yearly renewal that is still open stays open.
    WHEN p_old_due IS NOT NULL AND p_old_due < p_new_validity AND p_old_due >= p_today - 90
         AND EXISTS (
           SELECT 1 FROM generate_series(1, greatest(1, extract(year FROM p_new_validity)::int - extract(year FROM p_old_due)::int)) n
            WHERE (p_new_validity - make_interval(years => n))::date = p_old_due
         ) THEN p_old_due
    ELSE public.bis_first_anniversary(p_new_validity, p_today)
  END;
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
    NEW.annual_renewal_due := public.bis_first_anniversary(NEW.license_validity_date, v_today);
  END IF;
  -- The last renewal before the validity ends is the validity date itself.
  IF NEW.annual_renewal_due > NEW.license_validity_date THEN
    NEW.annual_renewal_due := NEW.license_validity_date;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS bis_projects_yearly_renewal ON public.bis_projects;
CREATE TRIGGER bis_projects_yearly_renewal
  BEFORE INSERT OR UPDATE OF license_validity_date, annual_renewal_due ON public.bis_projects
  FOR EACH ROW EXECUTE FUNCTION public.bis_projects_yearly_renewal();

-- Existing licences. updated_at stays (the lists sort by it, and idle applications are counted from it), and the
-- change history gets no line for a column that did not exist before.
ALTER TABLE public.bis_projects DISABLE TRIGGER bis_projects_touch_updated_at;
ALTER TABLE public.bis_projects DISABLE TRIGGER zz_audit_row_change;
UPDATE public.bis_projects
   SET annual_renewal_due = public.bis_first_anniversary(license_validity_date, (now() AT TIME ZONE 'Asia/Kolkata')::date)
 WHERE license_validity_date IS NOT NULL AND annual_renewal_due IS NULL;
ALTER TABLE public.bis_projects ENABLE TRIGGER zz_audit_row_change;
ALTER TABLE public.bis_projects ENABLE TRIGGER bis_projects_touch_updated_at;

-- ---------------------------------------------------------------------------
-- Yearly renewals that were done
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.bis_licence_yearly_renewals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES public.bis_projects(id) ON DELETE CASCADE,
  due_date date NOT NULL,
  done_on date NOT NULL,
  next_due date NOT NULL,
  old_validity date,
  new_validity date NOT NULL,
  note text NOT NULL DEFAULT '',
  created_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, due_date)
);

ALTER TABLE public.bis_licence_yearly_renewals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.bis_licence_yearly_renewals FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.bis_licence_yearly_renewals TO authenticated, service_role;

DROP POLICY IF EXISTS customer_lockout ON public.bis_licence_yearly_renewals;
CREATE POLICY customer_lockout ON public.bis_licence_yearly_renewals AS RESTRICTIVE TO authenticated
  USING (NOT (SELECT public.app_is_customer())) WITH CHECK (NOT (SELECT public.app_is_customer()));
DROP POLICY IF EXISTS bis_licence_yearly_renewals_select ON public.bis_licence_yearly_renewals;
CREATE POLICY bis_licence_yearly_renewals_select ON public.bis_licence_yearly_renewals FOR SELECT TO authenticated
  USING ((SELECT public.app_can_view(VARIADIC public.app_bis_paths())));
DROP POLICY IF EXISTS bis_licence_yearly_renewals_insert ON public.bis_licence_yearly_renewals;
CREATE POLICY bis_licence_yearly_renewals_insert ON public.bis_licence_yearly_renewals FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.app_can_edit('/bis/license-renewals')));
DROP POLICY IF EXISTS bis_licence_yearly_renewals_update ON public.bis_licence_yearly_renewals;
CREATE POLICY bis_licence_yearly_renewals_update ON public.bis_licence_yearly_renewals FOR UPDATE TO authenticated
  USING ((SELECT public.app_can_edit('/bis/license-renewals')))
  WITH CHECK ((SELECT public.app_can_edit('/bis/license-renewals')));
DROP POLICY IF EXISTS bis_licence_yearly_renewals_delete ON public.bis_licence_yearly_renewals;
CREATE POLICY bis_licence_yearly_renewals_delete ON public.bis_licence_yearly_renewals FOR DELETE TO authenticated
  USING ((SELECT public.app_is_admin()));

DROP TRIGGER IF EXISTS zz_audit_row_change ON public.bis_licence_yearly_renewals;
CREATE TRIGGER zz_audit_row_change AFTER INSERT OR UPDATE OR DELETE ON public.bis_licence_yearly_renewals
  FOR EACH ROW EXECUTE FUNCTION public.audit_row_change();

-- "Renewal Done": moves the yearly date on, keeps a history line and closes the renewal sheet of that year, so next
-- year's renewal starts on a new one. p_due_date is the date the person saw: a second click, or a licence someone else
-- renewed meanwhile, changes nothing.
CREATE OR REPLACE FUNCTION public.bis_yearly_renewal_done(
  p_project_id uuid, p_due_date date, p_done_on date, p_new_validity date DEFAULT NULL, p_note text DEFAULT ''
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_today date := (now() AT TIME ZONE 'Asia/Kolkata')::date;
  v_old public.bis_projects%ROWTYPE;
  v_validity date;
  v_next date;
BEGIN
  IF NOT public.app_can_edit('/bis/license-renewals') THEN
    RAISE EXCEPTION 'You do not have access to change licence renewals.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_old FROM public.bis_projects WHERE id = p_project_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Licence not found.' USING ERRCODE = 'P0002';
  END IF;
  IF p_due_date IS NULL OR v_old.annual_renewal_due IS DISTINCT FROM p_due_date THEN
    RAISE EXCEPTION 'The renewal date of this licence has changed. Refresh the list and check it again.' USING ERRCODE = '40001';
  END IF;
  IF p_done_on IS NULL OR p_done_on > v_today THEN
    RAISE EXCEPTION 'The date the renewal was done cannot be after today.' USING ERRCODE = '22023';
  END IF;
  v_validity := coalesce(p_new_validity, v_old.license_validity_date);
  IF v_validity < v_old.license_validity_date THEN
    RAISE EXCEPTION 'The new validity cannot be before the present validity (%).', to_char(v_old.license_validity_date, 'DD/MM/YYYY') USING ERRCODE = '22023';
  END IF;
  -- The next year: after the date just renewed, and not one that had already run out when the renewal was done.
  v_next := public.bis_first_anniversary(v_validity, greatest(p_due_date + 1, p_done_on - 89));
  IF v_next IS NULL OR v_next <= p_due_date OR v_next < p_done_on - 89 THEN
    RAISE EXCEPTION 'Enter the new validity date: the present validity ends with this renewal.' USING ERRCODE = '22023';
  END IF;

  UPDATE public.bis_projects
     SET license_validity_date = v_validity, annual_renewal_due = v_next
   WHERE id = p_project_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'You do not have access to change this licence.' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.bis_licence_yearly_renewals (project_id, due_date, done_on, next_due, old_validity, new_validity, note)
  VALUES (p_project_id, p_due_date, p_done_on, v_next, v_old.license_validity_date, v_validity, coalesce(trim(p_note), ''))
  ON CONFLICT (project_id, due_date) DO UPDATE
    SET done_on = excluded.done_on, next_due = excluded.next_due, old_validity = excluded.old_validity,
        new_validity = excluded.new_validity, note = excluded.note, created_by = auth.uid(), created_at = now();

  UPDATE public.bis_renewal_applications
     SET renewal_status = 'Renewal Granted', renewal_granted_date = coalesce(renewal_granted_date, p_done_on),
         new_validity_to = v_validity, updated_at = now()
   WHERE project_id = p_project_id
     AND coalesce(renewal_status, '') NOT IN ('Renewal Granted', 'Rejected');

  RETURN jsonb_build_object('next_due', v_next, 'validity', v_validity);
END;
$$;

-- ---------------------------------------------------------------------------
-- New validity dates from a list (Manak): CM/L number + validity, checked first, then saved
-- ---------------------------------------------------------------------------

-- p_rows: [{"cm_l": "8400112233", "validity": "2031-03-14"}]. With p_apply = false nothing is saved. Result per row:
--   change     the validity will change (p_apply: has changed)
--   same       the app already has this date
--   earlier    the date is before the one in the app; saved only with "force": true on the row
--   not_found  no licence with this CM/L number
--   no_date    the row has no date
--   repeated   the CM/L number is in the list more than once with different dates; nothing is saved for it
CREATE OR REPLACE FUNCTION public.bis_import_licence_validity(p_rows jsonb, p_apply boolean DEFAULT false)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_today date := (now() AT TIME ZONE 'Asia/Kolkata')::date;
  r record;
  v_p record;
  v_status text;
  v_due date;
  v_out jsonb := '[]'::jsonb;
BEGIN
  IF NOT public.app_can_edit('/bis/license-renewals') THEN
    RAISE EXCEPTION 'You do not have access to change licence renewals.' USING ERRCODE = '42501';
  END IF;
  IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' OR jsonb_array_length(p_rows) = 0 THEN
    RAISE EXCEPTION 'The list is empty.' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(p_rows) > 5000 THEN
    RAISE EXCEPTION 'The list is too long (at most 5000 licences at a time).' USING ERRCODE = '22023';
  END IF;

  FOR r IN
    SELECT regexp_replace(coalesce(e->>'cm_l', ''), '\D', '', 'g') AS cm_l,
           min((e->>'validity')::date) AS validity,
           count(DISTINCT (e->>'validity')::date) AS dates,
           bool_or(coalesce((e->>'force')::boolean, false)) AS force,
           min(n) AS n
      FROM jsonb_array_elements(p_rows) WITH ORDINALITY x(e, n)
     GROUP BY 1
     ORDER BY min(n)
  LOOP
    v_due := NULL;
    SELECT p.id, p.license_validity_date, p.annual_renewal_due, p.is_qe_managed, c.company_name
      INTO v_p
      FROM public.bis_projects p
      LEFT JOIN public.clients c ON c.id = p.client_id
     WHERE r.cm_l <> '' AND p.cm_l_digits = r.cm_l
       AND lower(coalesce(p.project_kind, '')) NOT IN ('inclusion', 'application')
     LIMIT 1;
    IF v_p.id IS NULL THEN
      v_status := 'not_found';
    ELSIF r.dates = 0 THEN
      v_status := 'no_date';
    ELSIF r.dates > 1 THEN
      v_status := 'repeated';
    ELSIF v_p.license_validity_date = r.validity THEN
      v_status := 'same';
    ELSE
      v_status := CASE WHEN r.validity < v_p.license_validity_date THEN 'earlier' ELSE 'change' END;
      v_due := public.bis_yearly_date_after_validity(v_p.license_validity_date, v_p.annual_renewal_due, r.validity, v_today);
      IF p_apply AND (v_status = 'change' OR r.force) THEN
        UPDATE public.bis_projects SET license_validity_date = r.validity, annual_renewal_due = v_due WHERE id = v_p.id;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'You do not have access to change this licence.' USING ERRCODE = '42501';
        END IF;
        v_status := 'change';
      END IF;
    END IF;
    v_out := v_out || jsonb_build_object(
      'cm_l', r.cm_l, 'status', v_status, 'project_id', v_p.id, 'client', v_p.company_name,
      'qe_managed', coalesce(v_p.is_qe_managed, false),
      'old_validity', v_p.license_validity_date, 'new_validity', r.validity,
      'old_due', v_p.annual_renewal_due, 'new_due', coalesce(v_due, v_p.annual_renewal_due));
  END LOOP;
  RETURN v_out;
END;
$$;

-- ---------------------------------------------------------------------------
-- The number beside "Daily Work" in the menu: what one person has to do today
-- ---------------------------------------------------------------------------

-- The same work as the list "Today" on the page (dailyWorkApi.isForToday): a next action that is due, a BIS notice
-- whose reply is due within 3 days or has no date, a yearly renewal due within 3 days or within 7 days of its last date.
CREATE OR REPLACE FUNCTION public.bis_work_for_today(p_person text)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  WITH t AS (SELECT (now() AT TIME ZONE 'Asia/Kolkata')::date AS today)
  SELECT (
    SELECT count(*) FROM public.bis_projects p, t
     WHERE lower(trim(p.case_handled_by)) = lower(trim(p_person))
       AND lower(coalesce(p.project_kind, '')) <> 'inclusion'
       AND ((p.next_action_date <= t.today AND p.status::text <> 'cancelled')
            OR (p.is_qe_managed AND lower(coalesce(p.project_kind, '')) <> 'application'
                AND (p.annual_renewal_due BETWEEN t.today AND t.today + 3
                     OR p.annual_renewal_due BETWEEN t.today - 90 AND t.today - 83)))
  )::int + (
    SELECT count(*) FROM public.bis_stop_marking_cases c, t
     WHERE lower(trim(c.case_handled_by)) = lower(trim(p_person))
       AND ((c.status NOT IN ('replied', 'closed') AND (c.bis_deadline IS NULL OR c.bis_deadline <= t.today + 3))
            OR (c.status <> 'closed' AND c.next_action_date <= t.today))
  )::int;
$$;

REVOKE ALL ON FUNCTION public.bis_work_for_today(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bis_work_for_today(text) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.bis_first_anniversary(date, date) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.bis_yearly_date_after_validity(date, date, date, date) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.bis_yearly_renewal_done(uuid, date, date, date, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.bis_import_licence_validity(jsonb, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bis_first_anniversary(date, date) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.bis_yearly_date_after_validity(date, date, date, date) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.bis_yearly_renewal_done(uuid, date, date, date, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.bis_import_licence_validity(jsonb, boolean) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
