-- BIS tests: licence validity and yearly renewal, the validity list, file access, change history.
-- Run as supabase_admin against a database that has every migration (never against the live one):
--   psql -v ON_ERROR_STOP=1 -f backend/database/tests/bis.sql
-- Everything runs in one transaction and is rolled back. It stops at the first check that fails.

BEGIN;

\ir helpers.sql

CREATE FUNCTION pg_temp.today() RETURNS date LANGUAGE sql AS $$ SELECT (now() AT TIME ZONE 'Asia/Kolkata')::date $$;
-- Today plus some days, moved by whole years.
CREATE FUNCTION pg_temp.day(p_days int, p_years int DEFAULT 0) RETURNS date LANGUAGE sql AS $$
  SELECT ((pg_temp.today() + p_days) + make_interval(years => p_years))::date;
$$;
CREATE FUNCTION pg_temp.due(p_id text) RETURNS date LANGUAGE sql AS $$
  SELECT annual_renewal_due FROM public.bis_projects WHERE id = ('00000000-0000-4000-8000-00000000' || p_id)::uuid;
$$;
CREATE FUNCTION pg_temp.validity(p_id text) RETURNS date LANGUAGE sql AS $$
  SELECT license_validity_date FROM public.bis_projects WHERE id = ('00000000-0000-4000-8000-00000000' || p_id)::uuid;
$$;
CREATE FUNCTION pg_temp.result_of(p_result jsonb, p_cm_l text) RETURNS text LANGUAGE sql AS $$
  SELECT e->>'status' FROM jsonb_array_elements(p_result) e WHERE e->>'cm_l' = p_cm_l;
$$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO authenticated;

INSERT INTO auth.users (id, email) VALUES
  ('00000000-0000-4000-8000-00000000b001', 'bis-admin@example.invalid'),
  ('00000000-0000-4000-8000-00000000b002', 'bis-staff@example.invalid'),
  ('00000000-0000-4000-8000-00000000b003', 'bis-none@example.invalid');
INSERT INTO public.user_profiles (id, email, full_name, role, status) VALUES
  ('00000000-0000-4000-8000-00000000b001', 'bis-admin@example.invalid', 'Admin', 'admin', 'Active'),
  ('00000000-0000-4000-8000-00000000b002', 'bis-staff@example.invalid', 'Staff', 'staff', 'Active'),
  ('00000000-0000-4000-8000-00000000b003', 'bis-none@example.invalid', 'Nobody', 'staff', 'Active')
ON CONFLICT (id) DO UPDATE SET role = EXCLUDED.role, status = 'Active', designation = NULL, department_name = NULL, division = NULL;
INSERT INTO public.module_access_rules (subject_type, subject_key, module_key, access_level) VALUES
  ('user', '00000000-0000-4000-8000-00000000b002', '/bis', 'edit'),
  ('user', '00000000-0000-4000-8000-00000000b003', '/finance', 'edit');
INSERT INTO public.clients (id, company_name) VALUES ('00000000-0000-4000-8000-00000000bc01', 'BIS Test Client');
INSERT INTO public.is_codes (id, is_number) VALUES ('00000000-0000-4000-8000-00000000bd01', 'IS 99999');

-- 1) The yearly date -------------------------------------------------------------------------------------------
SELECT pg_temp.eq('validity in 5 years: the first anniversary from today', public.bis_first_anniversary('2031-03-14', '2026-12-23'), '2027-03-14'::date);
SELECT pg_temp.eq('anniversary later this year', public.bis_first_anniversary('2031-12-30', '2026-12-23'), '2026-12-30'::date);
SELECT pg_temp.eq('anniversary today', public.bis_first_anniversary('2031-12-23', '2026-12-23'), '2026-12-23'::date);
SELECT pg_temp.eq('validity within a year is the yearly date', public.bis_first_anniversary('2027-11-30', '2026-12-23'), '2027-11-30'::date);
SELECT pg_temp.eq('a past validity stays', public.bis_first_anniversary('2024-05-01', '2026-12-23'), '2024-05-01'::date);
SELECT pg_temp.eq('29 February', public.bis_first_anniversary('2028-02-29', '2026-12-23'), '2027-02-28'::date);

SELECT pg_temp.eq('one year more: this renewal is done',
  public.bis_yearly_date_after_validity('2027-01-15', '2027-01-15', '2028-01-15', '2026-12-23'), '2028-01-15'::date);
-- BIS gives five years only when the renewal is done.
SELECT pg_temp.eq('five years more, renewal was late: due a year after it',
  public.bis_yearly_date_after_validity('2026-12-10', '2026-12-10', '2031-12-10', '2026-12-23'), '2027-12-10'::date);
SELECT pg_temp.eq('five years more, renewed inside the window: due a year after it',
  public.bis_yearly_date_after_validity('2027-01-15', '2027-01-15', '2032-01-15', '2026-12-23'), '2028-01-15'::date);
SELECT pg_temp.eq('four years more (the app had the renewal, not the five years): the yearly date stays',
  public.bis_yearly_date_after_validity('2027-10-20', '2027-10-20', '2031-10-20', '2026-12-23'), '2027-10-20'::date);
SELECT pg_temp.eq('the same, with that date already late: it stays open',
  public.bis_yearly_date_after_validity('2027-03-10', '2027-03-10', '2031-03-10', '2027-04-01'), '2027-03-10'::date);
SELECT pg_temp.eq('a corrected day keeps the year that was renewed',
  public.bis_yearly_date_after_validity('2031-06-10', '2028-06-10', '2031-06-12', '2027-04-01'), '2028-06-12'::date);
SELECT pg_temp.eq('a new licence for five years: due after one year',
  public.bis_yearly_date_after_validity(NULL, NULL, '2031-12-22', '2026-12-23'), '2027-12-22'::date);
SELECT pg_temp.eq('a validity too far away does not stop the reminders',
  public.bis_yearly_date_after_validity('2027-01-15', '2027-01-15', '2036-01-15', '2026-12-23'), '2027-01-15'::date);
SELECT pg_temp.eq('an old date in the app: the next anniversary',
  public.bis_yearly_date_after_validity('2024-05-01', '2024-05-01', '2029-05-01', '2026-12-23'), '2027-05-01'::date);
SELECT pg_temp.eq('another day of the year: the next anniversary',
  public.bis_yearly_date_after_validity('2027-01-15', '2027-01-15', '2031-08-20', '2026-12-23'), '2027-08-20'::date);

-- 2) Saving a licence -------------------------------------------------------------------------------------------
SET LOCAL ROLE authenticated;
SELECT pg_temp.sign_in('00000000-0000-4000-8000-00000000b002', 'aal1');
-- As the old web app saves it: only the validity.
INSERT INTO public.bis_projects (id, client_id, project_kind, title, status, cm_l_digits, license_validity_date, is_qe_managed) VALUES
  ('00000000-0000-4000-8000-00000000b101', '00000000-0000-4000-8000-00000000bc01', 'new_license', 'Late', 'completed', '9900000101', pg_temp.day(-13), true),
  ('00000000-0000-4000-8000-00000000b102', '00000000-0000-4000-8000-00000000bc01', 'new_license', 'Five years', 'completed', '9900000102', pg_temp.day(20, 4), true),
  ('00000000-0000-4000-8000-00000000b103', '00000000-0000-4000-8000-00000000bc01', 'new_license', 'Old date', 'completed', '9900000103', pg_temp.day(-400), true),
  ('00000000-0000-4000-8000-00000000b104', '00000000-0000-4000-8000-00000000bc01', 'new_license', 'No date', 'completed', '9900000104', NULL, true);
SELECT pg_temp.eq('a late licence keeps its date', pg_temp.due('b101'), pg_temp.day(-13));
SELECT pg_temp.eq('a five-year licence is due on its next anniversary', pg_temp.due('b102'), pg_temp.day(20));
SELECT pg_temp.eq('no validity, no yearly date', pg_temp.due('b104'), NULL::date);

UPDATE public.bis_projects SET license_validity_date = pg_temp.day(-13, 1) WHERE id = '00000000-0000-4000-8000-00000000b101';
SELECT pg_temp.eq('old web app: one year more moves the yearly date', pg_temp.due('b101'), pg_temp.day(-13, 1));
UPDATE public.bis_projects SET annual_renewal_due = pg_temp.day(-13), license_validity_date = pg_temp.day(-13) WHERE id = '00000000-0000-4000-8000-00000000b101';
UPDATE public.bis_projects SET annual_renewal_due = pg_temp.day(100) WHERE id = '00000000-0000-4000-8000-00000000b101';
SELECT pg_temp.eq('never after the validity', pg_temp.due('b101'), pg_temp.day(-13));

-- 3) Renewal Done -----------------------------------------------------------------------------------------------
INSERT INTO public.bis_renewal_applications (id, project_id, client_id, renewal_status) VALUES
  ('00000000-0000-4000-8000-00000000b201', '00000000-0000-4000-8000-00000000b102', '00000000-0000-4000-8000-00000000bc01', 'Initiated');

SELECT pg_temp.refused('the last year needs a new validity',
  $q$SELECT public.bis_yearly_renewal_done('00000000-0000-4000-8000-00000000b101', pg_temp.day(-13), pg_temp.today())$q$, 'new validity');
SELECT pg_temp.refused('not on a date after today',
  $q$SELECT public.bis_yearly_renewal_done('00000000-0000-4000-8000-00000000b102', pg_temp.day(20), pg_temp.day(1))$q$, 'after today');
SELECT pg_temp.refused('not with a shorter validity',
  $q$SELECT public.bis_yearly_renewal_done('00000000-0000-4000-8000-00000000b102', pg_temp.day(20), pg_temp.today(), pg_temp.day(20, 2))$q$, 'before the present validity');

SELECT pg_temp.eq('renewal done: due next year',
  public.bis_yearly_renewal_done('00000000-0000-4000-8000-00000000b102', pg_temp.day(20), pg_temp.today())->>'next_due', pg_temp.day(20, 1)::text);
SELECT pg_temp.eq('the validity stays', pg_temp.validity('b102'), pg_temp.day(20, 4));
SELECT pg_temp.eq('its renewal sheet is closed',
  (SELECT renewal_status FROM public.bis_renewal_applications WHERE id = '00000000-0000-4000-8000-00000000b201'), 'Renewal Granted');
SELECT pg_temp.eq('one history line',
  (SELECT count(*)::int FROM public.bis_licence_yearly_renewals WHERE project_id = '00000000-0000-4000-8000-00000000b102' AND due_date = pg_temp.day(20)), 1);
SELECT pg_temp.refused('a second click changes nothing',
  $q$SELECT public.bis_yearly_renewal_done('00000000-0000-4000-8000-00000000b102', pg_temp.day(20), pg_temp.today())$q$, 'has changed');

SELECT pg_temp.eq('late renewal with the new five years: due next year',
  public.bis_yearly_renewal_done('00000000-0000-4000-8000-00000000b101', pg_temp.day(-13), pg_temp.today(), pg_temp.day(-13, 5))->>'next_due', pg_temp.day(-13, 1)::text);
SELECT pg_temp.eq('an old date: the years in between are not asked again',
  (public.bis_yearly_renewal_done('00000000-0000-4000-8000-00000000b103', pg_temp.day(-400), pg_temp.today(), pg_temp.day(-400, 5))->>'next_due')::date > pg_temp.day(-90), true);

-- 4) The validity list ------------------------------------------------------------------------------------------
UPDATE public.bis_projects SET license_validity_date = pg_temp.day(-10), annual_renewal_due = pg_temp.day(-10)
 WHERE id IN ('00000000-0000-4000-8000-00000000b103', '00000000-0000-4000-8000-00000000b104');
SELECT set_config('t.rows', jsonb_build_array(
  jsonb_build_object('cm_l', 'CM/L-9900000103', 'validity', pg_temp.day(-10, 5)),
  jsonb_build_object('cm_l', '9900000104', 'validity', pg_temp.day(-10)),
  jsonb_build_object('cm_l', '9900000102', 'validity', pg_temp.day(20, 1)),
  jsonb_build_object('cm_l', '9900000101', 'validity', pg_temp.day(5, 1)),
  jsonb_build_object('cm_l', '9900000101', 'validity', pg_temp.day(5, 2)),
  jsonb_build_object('cm_l', '9900000999', 'validity', pg_temp.day(5, 2)))::text, true);
SELECT set_config('t.preview', public.bis_import_licence_validity(current_setting('t.rows')::jsonb)::text, true);
SELECT pg_temp.eq('list: a later date', pg_temp.result_of(current_setting('t.preview')::jsonb, '9900000103'), 'change');
SELECT pg_temp.eq('list: the same date', pg_temp.result_of(current_setting('t.preview')::jsonb, '9900000104'), 'same');
SELECT pg_temp.eq('list: an earlier date', pg_temp.result_of(current_setting('t.preview')::jsonb, '9900000102'), 'earlier');
SELECT pg_temp.eq('list: twice with two dates', pg_temp.result_of(current_setting('t.preview')::jsonb, '9900000101'), 'repeated');
SELECT pg_temp.eq('list: unknown licence', pg_temp.result_of(current_setting('t.preview')::jsonb, '9900000999'), 'not_found');
SELECT pg_temp.eq('the check saves nothing', pg_temp.validity('b103'), pg_temp.day(-10));
SELECT public.bis_import_licence_validity(current_setting('t.rows')::jsonb, true);
SELECT pg_temp.eq('list: saved', pg_temp.validity('b103'), pg_temp.day(-10, 5));
SELECT pg_temp.eq('list: the late renewal is done', pg_temp.due('b103'), pg_temp.day(-10, 1));
SELECT pg_temp.eq('list: an earlier date is not saved by itself', pg_temp.validity('b102'), pg_temp.day(20, 4));
SELECT public.bis_import_licence_validity(jsonb_build_array(jsonb_build_object('cm_l', '9900000102', 'validity', pg_temp.day(20, 1), 'force', true)), true);
SELECT pg_temp.eq('list: an earlier date is saved when confirmed', pg_temp.validity('b102'), pg_temp.day(20, 1));

-- 5) Handled by, next action and the number in the menu --------------------------------------------------------
UPDATE public.bis_projects SET case_handled_by = 'Test Person', annual_renewal_due = pg_temp.day(200), license_validity_date = pg_temp.day(200, 2)
 WHERE id IN ('00000000-0000-4000-8000-00000000b101', '00000000-0000-4000-8000-00000000b102', '00000000-0000-4000-8000-00000000b103', '00000000-0000-4000-8000-00000000b104');
SELECT pg_temp.eq('nothing due today', public.bis_work_for_today('Test Person'), 0);
UPDATE public.bis_projects SET next_action = 'Call the client', next_action_date = pg_temp.today() WHERE id = '00000000-0000-4000-8000-00000000b101';
UPDATE public.bis_projects SET next_action = 'Call the client', next_action_date = pg_temp.day(1) WHERE id = '00000000-0000-4000-8000-00000000b102';
SELECT pg_temp.eq('a next action counts from its day', public.bis_work_for_today('Test Person'), 1);
UPDATE public.bis_projects SET annual_renewal_due = pg_temp.day(3) WHERE id = '00000000-0000-4000-8000-00000000b101';
SELECT pg_temp.eq('a licence counts once', public.bis_work_for_today('Test Person'), 1);
UPDATE public.bis_projects SET annual_renewal_due = pg_temp.day(3) WHERE id = '00000000-0000-4000-8000-00000000b103';
UPDATE public.bis_projects SET annual_renewal_due = pg_temp.day(-83) WHERE id = '00000000-0000-4000-8000-00000000b104';
SELECT pg_temp.eq('renewals due within 3 days and in the last week', public.bis_work_for_today('Test Person'), 3);
UPDATE public.bis_projects SET annual_renewal_due = pg_temp.day(-82) WHERE id = '00000000-0000-4000-8000-00000000b104';
SELECT pg_temp.eq('a late renewal with 8 days left does not count', public.bis_work_for_today('Test Person'), 2);
INSERT INTO public.bis_stop_marking_cases (id, client_id, is_code_id, bis_project_id, case_type, status, bis_deadline, case_handled_by) VALUES
  ('00000000-0000-4000-8000-00000000b301', '00000000-0000-4000-8000-00000000bc01', '00000000-0000-4000-8000-00000000bd01', '00000000-0000-4000-8000-00000000b101', 'sample_failure', 'open', pg_temp.day(3), ''),
  ('00000000-0000-4000-8000-00000000b302', '00000000-0000-4000-8000-00000000bc01', '00000000-0000-4000-8000-00000000bd01', '00000000-0000-4000-8000-00000000b101', 'sample_failure', 'open', NULL, 'Other Person'),
  ('00000000-0000-4000-8000-00000000b303', '00000000-0000-4000-8000-00000000bc01', '00000000-0000-4000-8000-00000000bd01', '00000000-0000-4000-8000-00000000b101', 'sample_failure', 'open', pg_temp.day(4), '');
SELECT pg_temp.eq('a notice starts with the person of its licence',
  (SELECT case_handled_by FROM public.bis_stop_marking_cases WHERE id = '00000000-0000-4000-8000-00000000b301'), 'Test Person');
SELECT pg_temp.eq('a chosen person stays',
  (SELECT case_handled_by FROM public.bis_stop_marking_cases WHERE id = '00000000-0000-4000-8000-00000000b302'), 'Other Person');
SELECT pg_temp.eq('a notice counts from 3 days before the reply is due', public.bis_work_for_today('test person '), 3);
SELECT pg_temp.eq('a notice without a reply date counts', public.bis_work_for_today('Other Person'), 1);
UPDATE public.bis_stop_marking_cases SET status = 'replied' WHERE id = '00000000-0000-4000-8000-00000000b301';
SELECT pg_temp.eq('an answered notice does not', public.bis_work_for_today('Test Person'), 2);
-- FMCS bank guarantee: counts from 30 days before it ends; a wrong date is left out and stops nothing.
UPDATE public.bis_projects SET annual_renewal_due = pg_temp.day(200) WHERE id = '00000000-0000-4000-8000-00000000b104';
INSERT INTO public.bis_project_module_data (bis_project_id, module_kind, payload) VALUES
  ('00000000-0000-4000-8000-00000000b104', 'fmcs-follow-up', jsonb_build_object('guaranteeValidUntil', pg_temp.day(31)));
SELECT pg_temp.eq('a bank guarantee with 31 days left does not count', public.bis_work_for_today('Test Person'), 2);
UPDATE public.bis_project_module_data SET payload = jsonb_build_object('guaranteeValidUntil', pg_temp.day(30)) WHERE module_kind = 'fmcs-follow-up';
SELECT pg_temp.eq('a bank guarantee that ends within 30 days counts', public.bis_work_for_today('Test Person'), 3);
UPDATE public.bis_project_module_data SET payload = '{"guaranteeValidUntil": "2026-13-99"}' WHERE module_kind = 'fmcs-follow-up';
SELECT pg_temp.eq('a date that does not exist stops nothing', public.bis_work_for_today('Test Person') >= 2, true);
UPDATE public.bis_project_module_data SET payload = '{"guaranteeValidUntil": ""}' WHERE module_kind = 'fmcs-follow-up';
SELECT pg_temp.eq('no guarantee date, no count', public.bis_work_for_today('Test Person'), 2);

-- 6) Access -----------------------------------------------------------------------------------------------------
SELECT pg_temp.sign_in('00000000-0000-4000-8000-00000000b003', 'aal1');
SELECT pg_temp.refused('no renewal without BIS rights',
  $q$SELECT public.bis_yearly_renewal_done('00000000-0000-4000-8000-00000000b103', pg_temp.day(-10), pg_temp.today())$q$, 'do not have access');
SELECT pg_temp.refused('no list without BIS rights',
  $q$SELECT public.bis_import_licence_validity('[{"cm_l":"9900000103","validity":"2031-01-01"}]')$q$, 'do not have access');
SELECT pg_temp.eq('no number without BIS rights', public.bis_work_for_today('Test Person'), 0);
SELECT pg_temp.eq('no history without BIS rights', (SELECT count(*)::int FROM public.bis_licence_yearly_renewals), 0);

-- 7) Files of the old sample-failure module ---------------------------------------------------------------------
SELECT pg_temp.refused('no upload without BIS rights',
  $q$INSERT INTO storage.objects (bucket_id, name) VALUES ('bis-sample-failure-files', 'test/a.pdf')$q$, 'row-level security');
SELECT pg_temp.sign_in('00000000-0000-4000-8000-00000000b002', 'aal1');
INSERT INTO storage.objects (bucket_id, name) VALUES ('bis-sample-failure-files', 'test/b.pdf');
SELECT pg_temp.eq('BIS staff see the file', (SELECT count(*)::int FROM storage.objects WHERE bucket_id = 'bis-sample-failure-files'), 1);
SELECT pg_temp.sign_in('00000000-0000-4000-8000-00000000b003', 'aal1');
SELECT pg_temp.eq('other staff do not', (SELECT count(*)::int FROM storage.objects WHERE bucket_id = 'bis-sample-failure-files'), 0);

-- 8) Change history ---------------------------------------------------------------------------------------------
RESET ROLE;
INSERT INTO public.laboratories (id, name) VALUES ('00000000-0000-4000-8000-00000000be01', 'Test Laboratory');
UPDATE public.laboratories SET name = 'Test Laboratory 2' WHERE id = '00000000-0000-4000-8000-00000000be01';
SELECT pg_temp.eq('a laboratory: old and new name',
  (SELECT old_data->>'name' || ' > ' || (new_data->>'name') FROM public.audit_log
    WHERE table_name = 'laboratories' AND row_id = '00000000-0000-4000-8000-00000000be01' AND action = 'U'), 'Test Laboratory > Test Laboratory 2');
INSERT INTO public.portal_customers (user_id, client_id) VALUES ('00000000-0000-4000-8000-00000000b003', '00000000-0000-4000-8000-00000000bc01');
SELECT pg_temp.eq('a portal login is found by its user',
  (SELECT count(*)::int FROM public.audit_log WHERE table_name = 'portal_customers' AND row_id = '00000000-0000-4000-8000-00000000b003'), 1);
INSERT INTO public.bis_renewal_reminder_settings (id) VALUES (1) ON CONFLICT DO NOTHING;
SELECT set_config('t.n', (SELECT count(*) FROM public.audit_log WHERE table_name = 'bis_renewal_reminder_settings')::text, true);
UPDATE public.bis_renewal_reminder_settings SET last_run_on = current_date - 1, office_last_run_on = current_date - 1;
SELECT pg_temp.eq('the daily reminder run is no history',
  (SELECT count(*)::text FROM public.audit_log WHERE table_name = 'bis_renewal_reminder_settings'), current_setting('t.n'));
UPDATE public.bis_renewal_reminder_settings SET enabled = NOT enabled;
SELECT pg_temp.eq('switching reminders is',
  (SELECT count(*)::text FROM public.audit_log WHERE table_name = 'bis_renewal_reminder_settings'), (current_setting('t.n')::int + 1)::text);
UPDATE public.bis_renewal_reminder_settings SET office_emails = 'office@example.invalid', office_enabled = true;
SELECT pg_temp.eq('so is the email to the office',
  (SELECT count(*)::text FROM public.audit_log WHERE table_name = 'bis_renewal_reminder_settings'), (current_setting('t.n')::int + 2)::text);
SET LOCAL ROLE authenticated;
SELECT pg_temp.sign_in('00000000-0000-4000-8000-00000000b002', 'aal1');
UPDATE public.bis_renewal_reminder_settings SET office_emails = 'staff@example.invalid';
SELECT pg_temp.eq('only an admin says who gets it', (SELECT office_emails FROM public.bis_renewal_reminder_settings), 'office@example.invalid');
SELECT pg_temp.sign_in('00000000-0000-4000-8000-00000000b001', 'aal2');
UPDATE public.bis_renewal_reminder_settings SET office_emails = 'admin@example.invalid';
SELECT pg_temp.eq('an admin can', (SELECT office_emails FROM public.bis_renewal_reminder_settings), 'admin@example.invalid');
RESET ROLE;
SELECT pg_temp.eq('renewals have a change history',
  (SELECT count(*) > 0 FROM public.audit_log WHERE table_name = 'bis_licence_yearly_renewals'), true);

ROLLBACK;
