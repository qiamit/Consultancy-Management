-- Finance: two small rules that every finance figure must share, so no two screens can disagree.
--
-- 1. finance_tax_invoice_booked: a tax invoice counts in the books only when it is neither cancelled
--    nor a draft. The app stores the screen status in extra.status_label and maps Draft / Sent /
--    Invoice to tax_status 'pending', so a draft is: status_label = 'Draft' while tax_status is not
--    'accepted' (the same test the app uses to show the word Draft). A draft is not a tax invoice.
--    Only tax invoices use this rule. Credit notes, sales debit notes and purchase bills are created
--    with the status Draft by default, so on those "Draft" does not mean "not issued"; they keep the
--    existing rule (everything that is not cancelled counts).
-- 2. finance_receipt_tds: the TDS a customer deducted on a receipt. The stored tds_amount wins. Only
--    a receipt saved before that column existed falls back to base x percent, where the base is
--    tds_taxable_amount when stored, else the receipt amount.
--
-- Adds two functions. Changes no data and no existing function. Safe to run again.

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

CREATE OR REPLACE FUNCTION public.finance_tax_invoice_booked(p_status text, p_extra jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT COALESCE(p_status, '') <> 'cancelled'
    AND NOT (
      COALESCE(p_status, '') <> 'accepted'
      AND lower(btrim(COALESCE(p_extra->>'status_label', ''))) = 'draft'
    );
$$;

CREATE OR REPLACE FUNCTION public.finance_receipt_tds(
  p_amount numeric,
  p_tds_amount numeric,
  p_tds_taxable_amount numeric,
  p_tds_percent numeric
)
RETURNS numeric
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT ROUND(GREATEST(0, COALESCE(
    p_tds_amount,
    COALESCE(p_tds_taxable_amount, p_amount, 0) * COALESCE(p_tds_percent, 0) / 100,
    0
  )), 2);
$$;

REVOKE ALL ON FUNCTION public.finance_tax_invoice_booked(text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.finance_tax_invoice_booked(text, jsonb) TO authenticated;
REVOKE ALL ON FUNCTION public.finance_receipt_tds(numeric, numeric, numeric, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.finance_receipt_tds(numeric, numeric, numeric, numeric) TO authenticated;

NOTIFY pgrst, 'reload schema';
