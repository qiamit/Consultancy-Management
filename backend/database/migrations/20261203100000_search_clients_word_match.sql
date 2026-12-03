-- Client search matches the company name word by word.
--
-- Before: the whole typed text had to appear in the name as one phrase, so "Maa Tarini Steel LLP" did not find
-- "Maa Tarini Steels LLP". Now every typed word must appear in the name, in the typed order, with anything
-- between: '%maa%tarini%steel%llp%'. Every character that is not a letter or digit becomes '%', so the pattern
-- needs no escaping. GST, contact person, mobile and city still match the typed text as one phrase.
--
-- Same signature, return columns, grants and ordering as 20261009060000_s7_client_master_v2.sql.

CREATE OR REPLACE FUNCTION public.search_clients(
  p_search           text    DEFAULT '',
  p_limit            integer DEFAULT 30,
  p_offset           integer DEFAULT 0,
  p_include_archived boolean DEFAULT false,
  p_company_type     text    DEFAULT NULL
)
RETURNS TABLE (
  id uuid, company_name text, gst_number text, company_type text, company_scale text,
  contact_person_name text, email text, country_code text, mobile text, address text,
  district text, city text, state text, pin_code text, country text,
  opening_balance numeric, balance_type text, archived_at timestamptz, total_count bigint,
  payment_term text, remark text
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
  WITH q AS (
    SELECT trim(COALESCE(p_search, '')) AS raw,
           '%' || replace(replace(replace(trim(COALESCE(p_search, '')), '\', '\\'), '%', '\%'), '_', '\_') || '%' AS pat,
           '%' || regexp_replace(trim(COALESCE(p_search, '')), '[^[:alnum:]]+', '%', 'g') || '%' AS name_pat
  )
  SELECT c.id, c.company_name, c.gst_number, c.company_type, c.company_scale,
         c.contact_person_name, c.email, c.country_code, c.mobile, c.address,
         c.district, c.city, c.state, c.pin_code, c.country,
         c.opening_balance, c.balance_type, c.archived_at,
         count(*) OVER () AS total_count,
         c.payment_term, c.remark
    FROM public.clients c, q
   WHERE (p_include_archived OR c.archived_at IS NULL)
     AND (p_company_type IS NULL OR c.company_type = p_company_type)
     AND (q.raw = ''
          OR c.company_name ILIKE q.name_pat
          OR c.company_name ILIKE q.pat
          OR c.gst_number ILIKE q.pat
          OR c.contact_person_name ILIKE q.pat
          OR c.mobile ILIKE q.pat
          OR c.city ILIKE q.pat)
   ORDER BY (lower(c.company_name) = lower(q.raw)) DESC,
            (c.company_name ILIKE replace(replace(replace(q.raw, '\', '\\'), '%', '\%'), '_', '\_') || '%') DESC,
            c.company_name ASC, c.id ASC
   LIMIT LEAST(GREATEST(COALESCE(p_limit, 30), 1), 200)
  OFFSET GREATEST(COALESCE(p_offset, 0), 0);
$$;

REVOKE ALL ON FUNCTION public.search_clients(text, integer, integer, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.search_clients(text, integer, integer, boolean, text) TO authenticated;
