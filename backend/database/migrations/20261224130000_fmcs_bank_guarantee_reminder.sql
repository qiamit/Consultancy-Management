-- FMCS bank guarantee: the menu number of Daily Work also counts a guarantee that ends within 30 days or has ended,
-- as the page does (features/bis/daily-work/dailyWorkApi.ts, isForToday). The FMCS Follow-Up of an application or
-- licence is the module 'fmcs-follow-up' of bis_project_module_data. Same signature and rights as before.
-- The date is compared as text (YYYY-MM-DD), so a wrong value can never stop the count.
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
                     OR p.annual_renewal_due BETWEEN t.today - 90 AND t.today - 83))
            OR (p.status::text <> 'cancelled' AND EXISTS (
                  SELECT 1 FROM public.bis_project_module_data m
                   WHERE m.bis_project_id = p.id AND m.module_kind = 'fmcs-follow-up'
                     AND m.payload->>'guaranteeValidUntil' ~ '^\d{4}-\d{2}-\d{2}$'
                     AND m.payload->>'guaranteeValidUntil' <= to_char(t.today + 30, 'YYYY-MM-DD'))))
  )::int + (
    SELECT count(*) FROM public.bis_stop_marking_cases c, t
     WHERE lower(trim(c.case_handled_by)) = lower(trim(p_person))
       AND ((c.status NOT IN ('replied', 'closed') AND (c.bis_deadline IS NULL OR c.bis_deadline <= t.today + 3))
            OR (c.status <> 'closed' AND c.next_action_date <= t.today))
  )::int;
$$;
REVOKE ALL ON FUNCTION public.bis_work_for_today(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bis_work_for_today(text) TO authenticated, service_role;
