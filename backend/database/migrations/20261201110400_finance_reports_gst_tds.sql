-- Finance reports: GST sales net of credit / debit notes and without drafts; TDS from the stored amount.
--
-- finance_report (last defined in 20261009300000_f21_reports.sql) keeps its signature, its five output
-- columns, security (invoker), search_path and grants. What changes:
--   gst_sales       booked tax invoices only (a draft is not a tax invoice), plus one row per credit note
--                   (negative) and per sales debit note (positive), so the column totals are the net
--                   outward supply and the net output GST for the period. Each note is dated by its own date.
--   party_sales     the same net figure per party.
--   hsn_sales       the same net figure per SAC / HSN (invoice lines + debit note lines - credit note lines).
--   tds_receivable  every receipt on which TDS was deducted, whatever the rate. Amount = the base the TDS
--                   was worked on, Tax = the stored TDS (public.finance_receipt_tds). It used to recompute
--                   receipt amount x percent and only for 2% and 10%.
--   gst_purchase and party_purchase are unchanged.
--   "Amount" stays the document value including GST, as before; taxable value = Amount - Tax.
--
-- finance_tds_report (last defined in 20261013120000_f22_bank_accounts_tds_audit.sql) now uses the same
-- TDS function and the same "TDS above zero" test, so TDS Return, TDS Receivable and the ledger agree.
--
-- finance_gst_sales_register is new: the GST sales register with taxable value and CGST / SGST / IGST.
-- The documents store one GST total and the supply mode (intra = CGST + SGST, inter = IGST), not a
-- per-line split, so CGST = half the GST (rounded) and SGST = the rest; on an invoice with several
-- lines this can differ from the printed invoice by a paisa. A document saved before the supply mode
-- was stored is classified from the two GSTINs, exactly as the app does on save.
-- Changes no data. Safe to run again.

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

CREATE OR REPLACE FUNCTION public.finance_report(p_report text, p_from date, p_to date)
RETURNS TABLE (
  label text,
  party_name text,
  document_number text,
  amount numeric,
  tax_amount numeric
)
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
  WITH bounds AS (
    SELECT COALESCE(p_from, CURRENT_DATE) AS d1, COALESCE(p_to, CURRENT_DATE) AS d2
  ), sale_docs AS (
    -- Outward supplies in the period, signed: invoices and debit notes add, credit notes subtract.
    SELECT 'GST sales'::text AS label, i.client_id, i.tax_invoice_number AS document_number,
      COALESCE(i.grand_total, 0) AS amount, COALESCE(i.tax_total, 0) AS tax
      FROM public.finance_tax_invoices i, bounds
      WHERE p_report IN ('gst_sales', 'party_sales')
        AND public.finance_tax_invoice_booked(i.tax_status, i.extra)
        AND i.tax_date BETWEEN bounds.d1 AND bounds.d2
    UNION ALL
    SELECT 'GST sales (credit note)', n.client_id, n.credit_note_number,
      -COALESCE(n.grand_total, 0), -COALESCE(n.tax_total, 0)
      FROM public.finance_credit_notes n, bounds
      WHERE p_report IN ('gst_sales', 'party_sales')
        AND n.credit_note_status IS DISTINCT FROM 'cancelled'
        AND n.credit_note_date BETWEEN bounds.d1 AND bounds.d2
    UNION ALL
    SELECT 'GST sales (debit note)', sd.client_id, sd.sales_debit_note_number,
      COALESCE(sd.grand_total, 0), COALESCE(sd.tax_total, 0)
      FROM public.finance_sales_debit_notes sd, bounds
      WHERE p_report IN ('gst_sales', 'party_sales')
        AND sd.sales_debit_note_status IS DISTINCT FROM 'cancelled'
        AND sd.sales_debit_note_date BETWEEN bounds.d1 AND bounds.d2
  ), sale_lines AS (
    SELECT l.extra->>'hsn_sac' AS hsn, COALESCE(l.line_total, 0) AS amount, COALESCE(l.line_tax, 0) AS tax
      FROM public.finance_tax_invoice_lines l
      JOIN public.finance_tax_invoices i ON i.id = l.tax_invoice_id
      CROSS JOIN bounds
      WHERE p_report = 'hsn_sales'
        AND public.finance_tax_invoice_booked(i.tax_status, i.extra)
        AND i.tax_date BETWEEN bounds.d1 AND bounds.d2
    UNION ALL
    SELECT l.extra->>'hsn_sac', -COALESCE(l.line_total, 0), -COALESCE(l.line_tax, 0)
      FROM public.finance_credit_note_lines l
      JOIN public.finance_credit_notes n ON n.id = l.credit_note_id
      CROSS JOIN bounds
      WHERE p_report = 'hsn_sales'
        AND n.credit_note_status IS DISTINCT FROM 'cancelled'
        AND n.credit_note_date BETWEEN bounds.d1 AND bounds.d2
    UNION ALL
    SELECT l.extra->>'hsn_sac', COALESCE(l.line_total, 0), COALESCE(l.line_tax, 0)
      FROM public.finance_sales_debit_note_lines l
      JOIN public.finance_sales_debit_notes sd ON sd.id = l.sales_debit_note_id
      CROSS JOIN bounds
      WHERE p_report = 'hsn_sales'
        AND sd.sales_debit_note_status IS DISTINCT FROM 'cancelled'
        AND sd.sales_debit_note_date BETWEEN bounds.d1 AND bounds.d2
  )
  SELECT s.label, c.company_name, s.document_number, ROUND(s.amount, 2), ROUND(s.tax, 2)
  FROM sale_docs s
  LEFT JOIN public.clients c ON c.id = s.client_id
  WHERE p_report = 'gst_sales'
  UNION ALL
  SELECT 'GST purchase', c.company_name, b.purchase_bill_number,
    ROUND(COALESCE(b.grand_total, 0), 2), ROUND(COALESCE(b.tax_total, 0), 2)
  FROM public.finance_purchase_bills b
  LEFT JOIN public.clients c ON c.id = b.client_id
  CROSS JOIN bounds
  WHERE p_report = 'gst_purchase'
    AND b.purchase_status IS DISTINCT FROM 'cancelled'
    AND b.purchase_date BETWEEN bounds.d1 AND bounds.d2
  UNION ALL
  SELECT 'Party sales', c.company_name, '', ROUND(SUM(s.amount), 2), ROUND(SUM(s.tax), 2)
  FROM sale_docs s
  JOIN public.clients c ON c.id = s.client_id
  WHERE p_report = 'party_sales'
  GROUP BY c.company_name
  UNION ALL
  SELECT 'Party purchase', c.company_name, '',
    ROUND(SUM(COALESCE(b.grand_total, 0)), 2), ROUND(SUM(COALESCE(b.tax_total, 0)), 2)
  FROM public.finance_purchase_bills b
  JOIN public.clients c ON c.id = b.client_id
  CROSS JOIN bounds
  WHERE p_report = 'party_purchase'
    AND b.purchase_status IS DISTINCT FROM 'cancelled'
    AND b.purchase_date BETWEEN bounds.d1 AND bounds.d2
  GROUP BY c.company_name
  UNION ALL
  SELECT 'SAC / HSN sales', '', COALESCE(NULLIF(btrim(s.hsn), ''), 'No SAC'),
    ROUND(SUM(s.amount), 2), ROUND(SUM(s.tax), 2)
  FROM sale_lines s
  WHERE p_report = 'hsn_sales'
  GROUP BY 3
  UNION ALL
  SELECT 'TDS receivable', c.company_name, t.receipt_number,
    ROUND(COALESCE(t.tds_taxable_amount, t.amount, 0), 2),
    public.finance_receipt_tds(t.amount, t.tds_amount, t.tds_taxable_amount, t.tds_percent)
  FROM public.transactions t
  LEFT JOIN public.clients c ON c.id = t.client_id
  CROSS JOIN bounds
  WHERE p_report = 'tds_receivable'
    AND t.payment_flow = 'in'
    AND public.finance_receipt_tds(t.amount, t.tds_amount, t.tds_taxable_amount, t.tds_percent) > 0
    AND t.txn_date BETWEEN bounds.d1 AND bounds.d2
  ORDER BY 1, 2, 3;
$$;

CREATE OR REPLACE FUNCTION public.finance_tds_report(p_from date, p_to date)
RETURNS TABLE (
  txn_date date,
  pan text,
  party_name text,
  tds_section text,
  taxable_amount numeric,
  tds_amount numeric
)
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
  SELECT t.txn_date::date,
    COALESCE(c.pan, ''),
    COALESCE(NULLIF(btrim(c.company_name), ''), 'Unlinked party'),
    COALESCE(NULLIF(btrim(t.tds_section), ''), 'Section not recorded'),
    ROUND(COALESCE(t.tds_taxable_amount, t.amount, 0), 2),
    public.finance_receipt_tds(t.amount, t.tds_amount, t.tds_taxable_amount, t.tds_percent)
  FROM public.transactions t
  LEFT JOIN public.clients c ON c.id = t.client_id
  WHERE t.payment_flow = 'in'
    AND public.finance_receipt_tds(t.amount, t.tds_amount, t.tds_taxable_amount, t.tds_percent) > 0
    AND t.txn_date BETWEEN COALESCE(p_from, CURRENT_DATE) AND COALESCE(p_to, CURRENT_DATE)
  ORDER BY t.txn_date, c.company_name, t.receipt_number;
$$;

CREATE OR REPLACE FUNCTION public.finance_gst_sales_register(p_from date, p_to date)
RETURNS TABLE (
  document_type text,
  document_date date,
  document_number text,
  against_invoice text,
  party_name text,
  party_gstin text,
  supply_mode text,
  taxable_value numeric,
  cgst numeric,
  sgst numeric,
  igst numeric,
  tax_total numeric,
  document_total numeric
)
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
  WITH bounds AS (
    SELECT COALESCE(p_from, CURRENT_DATE) AS d1, COALESCE(p_to, CURRENT_DATE) AS d2
  ), company AS (
    SELECT (SELECT ls.gst_number FROM public.lab_settings ls
             ORDER BY (ls.id = '00000000-0000-0000-0000-000000000001'::uuid) DESC LIMIT 1) AS gstin
  ), docs AS (
    SELECT 'Tax invoice'::text AS document_type, 1 AS sign, i.tax_date AS document_date,
      i.tax_invoice_number AS document_number, ''::text AS against_invoice,
      i.client_id, i.extra, COALESCE(i.grand_total, 0) AS total, COALESCE(i.tax_total, 0) AS tax
      FROM public.finance_tax_invoices i, bounds
      WHERE public.finance_tax_invoice_booked(i.tax_status, i.extra)
        AND i.tax_date BETWEEN bounds.d1 AND bounds.d2
    UNION ALL
    SELECT 'Credit note', -1, n.credit_note_date, n.credit_note_number,
      COALESCE(n.extra->>'reference_no', ''), n.client_id, n.extra, COALESCE(n.grand_total, 0), COALESCE(n.tax_total, 0)
      FROM public.finance_credit_notes n, bounds
      WHERE n.credit_note_status IS DISTINCT FROM 'cancelled'
        AND n.credit_note_date BETWEEN bounds.d1 AND bounds.d2
    UNION ALL
    SELECT 'Debit note', 1, sd.sales_debit_note_date, sd.sales_debit_note_number,
      COALESCE(sd.extra->>'reference_no', ''), sd.client_id, sd.extra, COALESCE(sd.grand_total, 0), COALESCE(sd.tax_total, 0)
      FROM public.finance_sales_debit_notes sd, bounds
      WHERE sd.sales_debit_note_status IS DISTINCT FROM 'cancelled'
        AND sd.sales_debit_note_date BETWEEN bounds.d1 AND bounds.d2
  ), classified AS (
    SELECT d.*,
      COALESCE(NULLIF(btrim(c.company_name), ''), NULLIF(btrim(d.extra->>'client_name'), ''), 'Party not linked') AS party_name,
      COALESCE(NULLIF(btrim(d.extra->>'client_gst_number'), ''), NULLIF(btrim(c.gst_number), ''), '') AS party_gstin,
      CASE
        WHEN d.extra->>'gst_supply_mode' IN ('intra', 'inter') THEN d.extra->>'gst_supply_mode'
        ELSE public.sale_gst_supply_mode(
          (SELECT gstin FROM company),
          COALESCE(NULLIF(btrim(d.extra->>'client_gst_number'), ''), c.gst_number))
      END AS supply_mode
    FROM docs d
    LEFT JOIN public.clients c ON c.id = d.client_id
  )
  SELECT k.document_type, k.document_date, k.document_number, k.against_invoice, k.party_name, k.party_gstin,
    k.supply_mode,
    ROUND(k.sign * (k.total - k.tax), 2),
    CASE WHEN k.supply_mode = 'inter' THEN 0 ELSE k.sign * ROUND(k.tax / 2, 2) END,
    CASE WHEN k.supply_mode = 'inter' THEN 0 ELSE k.sign * (ROUND(k.tax, 2) - ROUND(k.tax / 2, 2)) END,
    CASE WHEN k.supply_mode = 'inter' THEN k.sign * ROUND(k.tax, 2) ELSE 0 END,
    ROUND(k.sign * k.tax, 2),
    ROUND(k.sign * k.total, 2)
  FROM classified k
  ORDER BY k.document_date, k.document_type, k.document_number;
$$;

REVOKE ALL ON FUNCTION public.finance_report(text, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.finance_report(text, date, date) TO authenticated;
REVOKE ALL ON FUNCTION public.finance_tds_report(date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.finance_tds_report(date, date) TO authenticated;
REVOKE ALL ON FUNCTION public.finance_gst_sales_register(date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.finance_gst_sales_register(date, date) TO authenticated;

NOTIFY pgrst, 'reload schema';
