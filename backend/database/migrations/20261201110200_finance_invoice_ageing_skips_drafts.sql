-- Finance: a draft tax invoice is not a receivable.
-- client_invoice_balances (the receipt form's invoice list), invoice_ageing_summary (ageing totals) and
-- invoice_ids_for_age_bucket (the ageing filter on the invoice list) now skip draft invoices as well as
-- cancelled ones, using public.finance_tax_invoice_booked. Nothing else in them changes.
-- All three were last defined in 20261009260000_f17_sales_debit_notes.sql; signature, security (invoker),
-- search_path and grants are kept. invoice_outstanding_for is NOT changed: it answers "what is open on
-- this one invoice" for a row the user is looking at, draft or not.
-- Per-invoice outstanding stays grand total - receipts (net of refunds) - credit notes + sales debit notes,
-- never below 0; public.finance_receivables_reconciliation ties the sum of these to the party balance.
-- Changes no data. Safe to run again.

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

CREATE OR REPLACE FUNCTION public.client_invoice_balances(p_client_id uuid)
RETURNS TABLE (
  invoice_id uuid,
  invoice_number text,
  grand_total numeric,
  received numeric,
  credited numeric,
  outstanding numeric
)
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
  SELECT
    i.id,
    i.tax_invoice_number,
    ROUND(COALESCE(i.grand_total, 0), 2),
    t.received,
    t.credited,
    ROUND(GREATEST(0, COALESCE(i.grand_total, 0) - t.received - t.credited + t.debited), 2)
  FROM public.finance_tax_invoices i
  CROSS JOIN LATERAL public.invoice_settlement_totals(i.client_id, i.tax_invoice_number) t
  WHERE p_client_id IS NOT NULL
    AND i.client_id = p_client_id
    AND public.finance_tax_invoice_booked(i.tax_status, i.extra)
    AND btrim(COALESCE(i.tax_invoice_number, '')) <> ''
  ORDER BY i.tax_date DESC, i.tax_invoice_number DESC;
$$;

CREATE OR REPLACE FUNCTION public.invoice_ageing_summary(p_as_of date DEFAULT CURRENT_DATE)
RETURNS TABLE (
  bucket text,
  invoice_count integer,
  outstanding numeric
)
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
  WITH as_of AS (
    SELECT COALESCE(p_as_of, CURRENT_DATE) AS d
  ),
  open_rows AS (
    SELECT
      public.invoice_age_bucket(i.tax_date, (SELECT d FROM as_of)) AS bucket,
      ROUND(GREATEST(0, COALESCE(i.grand_total, 0) - t.received - t.credited + t.debited), 2) AS outstanding
    FROM public.finance_tax_invoices i
    CROSS JOIN LATERAL public.invoice_settlement_totals(i.client_id, i.tax_invoice_number) t
    WHERE public.finance_tax_invoice_booked(i.tax_status, i.extra)
      AND btrim(COALESCE(i.tax_invoice_number, '')) <> ''
  ),
  summed AS (
    SELECT bucket, COUNT(*)::integer AS invoice_count, ROUND(COALESCE(SUM(outstanding), 0), 2) AS outstanding
    FROM open_rows
    WHERE outstanding > 0.009
    GROUP BY bucket
  )
  SELECT b.bucket, COALESCE(s.invoice_count, 0), COALESCE(s.outstanding, 0)
  FROM (VALUES ('current'), ('d31_60'), ('d61_90'), ('over_90')) AS b(bucket)
  LEFT JOIN summed s ON s.bucket = b.bucket
  ORDER BY CASE b.bucket WHEN 'current' THEN 1 WHEN 'd31_60' THEN 2 WHEN 'd61_90' THEN 3 ELSE 4 END;
$$;

CREATE OR REPLACE FUNCTION public.invoice_ids_for_age_bucket(
  p_bucket text,
  p_as_of date DEFAULT CURRENT_DATE,
  p_search text DEFAULT '',
  p_limit integer DEFAULT 10,
  p_offset integer DEFAULT 0
)
RETURNS TABLE (invoice_id uuid, total_count bigint)
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
  WITH as_of AS (SELECT COALESCE(p_as_of, CURRENT_DATE) AS d),
  needle AS (SELECT NULLIF(btrim(COALESCE(p_search, '')), '') AS q),
  open_rows AS (
    SELECT
      i.id,
      i.tax_date,
      i.created_at,
      public.invoice_age_bucket(i.tax_date, (SELECT d FROM as_of)) AS bucket,
      ROUND(GREATEST(0, COALESCE(i.grand_total, 0) - t.received - t.credited + t.debited), 2) AS outstanding
    FROM public.finance_tax_invoices i
    CROSS JOIN LATERAL public.invoice_settlement_totals(i.client_id, i.tax_invoice_number) t
    WHERE p_bucket IN ('current', 'd31_60', 'd61_90', 'over_90')
      AND public.finance_tax_invoice_booked(i.tax_status, i.extra)
      AND btrim(COALESCE(i.tax_invoice_number, '')) <> ''
      AND (
        (SELECT q FROM needle) IS NULL
        OR i.tax_invoice_number ILIKE '%' || (SELECT q FROM needle) || '%'
        OR EXISTS (
          SELECT 1 FROM public.clients cl
          WHERE cl.id = i.client_id
            AND cl.company_name ILIKE '%' || (SELECT q FROM needle) || '%'
        )
      )
  ),
  matched AS (
    SELECT id, tax_date, created_at
    FROM open_rows
    WHERE outstanding > 0.009 AND bucket = p_bucket
  )
  SELECT m.id, COUNT(*) OVER ()
  FROM matched m
  ORDER BY m.tax_date DESC NULLS LAST, m.created_at DESC NULLS LAST, m.id DESC
  LIMIT LEAST(GREATEST(COALESCE(p_limit, 10), 1), 50)
  OFFSET GREATEST(COALESCE(p_offset, 0), 0);
$$;

REVOKE ALL ON FUNCTION public.client_invoice_balances(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.client_invoice_balances(uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.invoice_ageing_summary(date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.invoice_ageing_summary(date) TO authenticated;
REVOKE ALL ON FUNCTION public.invoice_ids_for_age_bucket(text, date, text, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.invoice_ids_for_age_bucket(text, date, text, integer, integer) TO authenticated;

NOTIFY pgrst, 'reload schema';
