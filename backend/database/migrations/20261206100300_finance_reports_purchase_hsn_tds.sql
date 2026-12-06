-- Finance reports: drafts left out, purchases net of debit notes, a GST purchase register, a rate-wise
-- SAC / HSN summary and the TDS deducted on payments made.
--
-- finance_report and finance_gst_sales_register (last defined in 20261201110400_finance_reports_gst_tds.sql)
-- keep their signature, output columns, security (invoker), search_path and grants. What changes:
--   Credit notes, sales debit notes, purchase bills and purchase debit notes count only when booked
--   (public.finance_document_booked), like tax invoices.
--   gst_purchase    one row per booked purchase bill plus one row per purchase debit note (negative), so the
--                   totals are the net inward supply and the net input GST for the period.
--   party_purchase  the same net figure per party.
--
-- New, all read-only:
--   finance_gst_purchase_register  the purchase side of the GST sales register: the vendor's GSTIN, the
--                   vendor's own invoice number and date (the document input credit is claimed on), taxable
--                   value and CGST / SGST / IGST. CGST / SGST are split from the stored GST total the same
--                   way as in the sales register.
--   finance_hsn_summary  outward supplies per SAC / HSN, GST rate and unit: quantity, taxable value and
--                   CGST / SGST / IGST (invoice lines + sales debit note lines - credit note lines). The rate
--                   is the line's stored rate; a line without one gets tax / taxable value.
--   finance_tds_payable_report  TDS deducted on payments made, with PAN and section, in the same columns
--                   as finance_tds_report.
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
        AND public.finance_document_booked(n.credit_note_status, n.extra)
        AND n.credit_note_date BETWEEN bounds.d1 AND bounds.d2
    UNION ALL
    SELECT 'GST sales (debit note)', sd.client_id, sd.sales_debit_note_number,
      COALESCE(sd.grand_total, 0), COALESCE(sd.tax_total, 0)
      FROM public.finance_sales_debit_notes sd, bounds
      WHERE p_report IN ('gst_sales', 'party_sales')
        AND public.finance_document_booked(sd.sales_debit_note_status, sd.extra)
        AND sd.sales_debit_note_date BETWEEN bounds.d1 AND bounds.d2
  ), purchase_docs AS (
    -- Inward supplies in the period, signed: purchase bills add, purchase debit notes subtract.
    SELECT 'GST purchase'::text AS label, b.client_id, b.purchase_bill_number AS document_number,
      COALESCE(b.grand_total, 0) AS amount, COALESCE(b.tax_total, 0) AS tax
      FROM public.finance_purchase_bills b, bounds
      WHERE p_report IN ('gst_purchase', 'party_purchase')
        AND public.finance_document_booked(b.purchase_status, b.extra)
        AND b.purchase_date BETWEEN bounds.d1 AND bounds.d2
    UNION ALL
    SELECT 'GST purchase (debit note)', d.client_id, d.debit_note_number,
      -COALESCE(d.grand_total, 0), -COALESCE(d.tax_total, 0)
      FROM public.finance_debit_notes d, bounds
      WHERE p_report IN ('gst_purchase', 'party_purchase')
        AND public.finance_document_booked(d.debit_note_status, d.extra)
        AND d.debit_note_date BETWEEN bounds.d1 AND bounds.d2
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
        AND public.finance_document_booked(n.credit_note_status, n.extra)
        AND n.credit_note_date BETWEEN bounds.d1 AND bounds.d2
    UNION ALL
    SELECT l.extra->>'hsn_sac', COALESCE(l.line_total, 0), COALESCE(l.line_tax, 0)
      FROM public.finance_sales_debit_note_lines l
      JOIN public.finance_sales_debit_notes sd ON sd.id = l.sales_debit_note_id
      CROSS JOIN bounds
      WHERE p_report = 'hsn_sales'
        AND public.finance_document_booked(sd.sales_debit_note_status, sd.extra)
        AND sd.sales_debit_note_date BETWEEN bounds.d1 AND bounds.d2
  )
  SELECT s.label, c.company_name, s.document_number, ROUND(s.amount, 2), ROUND(s.tax, 2)
  FROM sale_docs s
  LEFT JOIN public.clients c ON c.id = s.client_id
  WHERE p_report = 'gst_sales'
  UNION ALL
  SELECT pd.label, c.company_name, pd.document_number, ROUND(pd.amount, 2), ROUND(pd.tax, 2)
  FROM purchase_docs pd
  LEFT JOIN public.clients c ON c.id = pd.client_id
  WHERE p_report = 'gst_purchase'
  UNION ALL
  SELECT 'Party sales', c.company_name, '', ROUND(SUM(s.amount), 2), ROUND(SUM(s.tax), 2)
  FROM sale_docs s
  JOIN public.clients c ON c.id = s.client_id
  WHERE p_report = 'party_sales'
  GROUP BY c.company_name
  UNION ALL
  SELECT 'Party purchase', c.company_name, '', ROUND(SUM(pd.amount), 2), ROUND(SUM(pd.tax), 2)
  FROM purchase_docs pd
  JOIN public.clients c ON c.id = pd.client_id
  WHERE p_report = 'party_purchase'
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
      WHERE public.finance_document_booked(n.credit_note_status, n.extra)
        AND n.credit_note_date BETWEEN bounds.d1 AND bounds.d2
    UNION ALL
    SELECT 'Debit note', 1, sd.sales_debit_note_date, sd.sales_debit_note_number,
      COALESCE(sd.extra->>'reference_no', ''), sd.client_id, sd.extra, COALESCE(sd.grand_total, 0), COALESCE(sd.tax_total, 0)
      FROM public.finance_sales_debit_notes sd, bounds
      WHERE public.finance_document_booked(sd.sales_debit_note_status, sd.extra)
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

CREATE OR REPLACE FUNCTION public.finance_gst_purchase_register(p_from date, p_to date)
RETURNS TABLE (
  document_type text,
  document_date date,
  document_number text,
  vendor_invoice_no text,
  vendor_invoice_date text,
  against_bill text,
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
    SELECT 'Purchase bill'::text AS document_type, 1 AS sign, b.purchase_date AS document_date,
      b.purchase_bill_number AS document_number, ''::text AS against_bill,
      b.client_id, b.extra, COALESCE(b.grand_total, 0) AS total, COALESCE(b.tax_total, 0) AS tax
      FROM public.finance_purchase_bills b, bounds
      WHERE public.finance_document_booked(b.purchase_status, b.extra)
        AND b.purchase_date BETWEEN bounds.d1 AND bounds.d2
    UNION ALL
    SELECT 'Debit note', -1, d.debit_note_date, d.debit_note_number,
      COALESCE(d.extra->>'reference_no', ''), d.client_id, d.extra, COALESCE(d.grand_total, 0), COALESCE(d.tax_total, 0)
      FROM public.finance_debit_notes d, bounds
      WHERE public.finance_document_booked(d.debit_note_status, d.extra)
        AND d.debit_note_date BETWEEN bounds.d1 AND bounds.d2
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
  SELECT k.document_type, k.document_date, k.document_number,
    COALESCE(k.extra->>'vendor_invoice_no', ''), COALESCE(k.extra->>'vendor_invoice_date', ''),
    k.against_bill, k.party_name, k.party_gstin, k.supply_mode,
    ROUND(k.sign * (k.total - k.tax), 2),
    CASE WHEN k.supply_mode = 'inter' THEN 0 ELSE k.sign * ROUND(k.tax / 2, 2) END,
    CASE WHEN k.supply_mode = 'inter' THEN 0 ELSE k.sign * (ROUND(k.tax, 2) - ROUND(k.tax / 2, 2)) END,
    CASE WHEN k.supply_mode = 'inter' THEN k.sign * ROUND(k.tax, 2) ELSE 0 END,
    ROUND(k.sign * k.tax, 2),
    ROUND(k.sign * k.total, 2)
  FROM classified k
  ORDER BY k.document_date, k.document_type, k.document_number;
$$;

CREATE OR REPLACE FUNCTION public.finance_hsn_summary(p_from date, p_to date)
RETURNS TABLE (
  hsn_sac text,
  gst_rate numeric,
  unit text,
  quantity numeric,
  taxable_value numeric,
  cgst numeric,
  sgst numeric,
  igst numeric,
  tax_total numeric,
  total_value numeric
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
  ), doc_lines AS (
    SELECT 1 AS sign, i.client_id, i.extra AS doc_extra, l.extra->>'hsn_sac' AS hsn, l.gst_rate, l.unit_of_item,
      COALESCE(l.qty, 0) AS qty, COALESCE(l.line_total, 0) AS total, COALESCE(l.line_tax, 0) AS tax
      FROM public.finance_tax_invoice_lines l
      JOIN public.finance_tax_invoices i ON i.id = l.tax_invoice_id
      CROSS JOIN bounds
      WHERE public.finance_tax_invoice_booked(i.tax_status, i.extra)
        AND i.tax_date BETWEEN bounds.d1 AND bounds.d2
    UNION ALL
    SELECT -1, n.client_id, n.extra, l.extra->>'hsn_sac', l.gst_rate, l.unit_of_item,
      COALESCE(l.qty, 0), COALESCE(l.line_total, 0), COALESCE(l.line_tax, 0)
      FROM public.finance_credit_note_lines l
      JOIN public.finance_credit_notes n ON n.id = l.credit_note_id
      CROSS JOIN bounds
      WHERE public.finance_document_booked(n.credit_note_status, n.extra)
        AND n.credit_note_date BETWEEN bounds.d1 AND bounds.d2
    UNION ALL
    SELECT 1, sd.client_id, sd.extra, l.extra->>'hsn_sac', l.gst_rate, l.unit_of_item,
      COALESCE(l.qty, 0), COALESCE(l.line_total, 0), COALESCE(l.line_tax, 0)
      FROM public.finance_sales_debit_note_lines l
      JOIN public.finance_sales_debit_notes sd ON sd.id = l.sales_debit_note_id
      CROSS JOIN bounds
      WHERE public.finance_document_booked(sd.sales_debit_note_status, sd.extra)
        AND sd.sales_debit_note_date BETWEEN bounds.d1 AND bounds.d2
  ), classified AS (
    SELECT
      COALESCE(NULLIF(btrim(d.hsn), ''), 'No SAC / HSN') AS hsn,
      COALESCE(
        CASE WHEN btrim(COALESCE(d.gst_rate, '')) ~ '^[0-9]{1,3}(\.[0-9]{1,4})?$' THEN btrim(d.gst_rate)::numeric END,
        CASE WHEN d.total - d.tax <> 0 THEN ROUND(d.tax * 100 / (d.total - d.tax), 2) END,
        0) AS rate,
      COALESCE(NULLIF(btrim(d.unit_of_item), ''), '') AS unit,
      d.sign * d.qty AS qty,
      d.sign * (d.total - d.tax) AS taxable,
      d.sign * d.tax AS tax,
      d.sign * d.total AS total,
      CASE
        WHEN d.doc_extra->>'gst_supply_mode' IN ('intra', 'inter') THEN d.doc_extra->>'gst_supply_mode'
        ELSE public.sale_gst_supply_mode(
          (SELECT gstin FROM company),
          COALESCE(NULLIF(btrim(d.doc_extra->>'client_gst_number'), ''), c.gst_number))
      END AS supply_mode
    FROM doc_lines d
    LEFT JOIN public.clients c ON c.id = d.client_id
  ), grouped AS (
    SELECT k.hsn, k.rate, k.unit,
      SUM(k.qty) AS qty,
      SUM(k.taxable) AS taxable,
      COALESCE(SUM(k.tax) FILTER (WHERE k.supply_mode IS DISTINCT FROM 'inter'), 0) AS intra_tax,
      COALESCE(SUM(k.tax) FILTER (WHERE k.supply_mode = 'inter'), 0) AS inter_tax,
      SUM(k.total) AS total
    FROM classified k
    GROUP BY k.hsn, k.rate, k.unit
  )
  SELECT g.hsn, g.rate, g.unit, ROUND(g.qty, 3), ROUND(g.taxable, 2),
    ROUND(g.intra_tax / 2, 2),
    ROUND(g.intra_tax, 2) - ROUND(g.intra_tax / 2, 2),
    ROUND(g.inter_tax, 2),
    ROUND(g.intra_tax + g.inter_tax, 2),
    ROUND(g.total, 2)
  FROM grouped g
  ORDER BY g.hsn, g.rate, g.unit;
$$;

CREATE OR REPLACE FUNCTION public.finance_tds_payable_report(p_from date, p_to date)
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
  WHERE t.payment_flow = 'out'
    AND COALESCE(t.extra->>'book', '') = 'payment_made'
    AND public.finance_receipt_tds(t.amount, t.tds_amount, t.tds_taxable_amount, t.tds_percent) > 0
    AND t.txn_date BETWEEN COALESCE(p_from, CURRENT_DATE) AND COALESCE(p_to, CURRENT_DATE)
  ORDER BY t.txn_date, c.company_name, t.receipt_number;
$$;

REVOKE ALL ON FUNCTION public.finance_report(text, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.finance_report(text, date, date) TO authenticated;
REVOKE ALL ON FUNCTION public.finance_gst_sales_register(date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.finance_gst_sales_register(date, date) TO authenticated;
REVOKE ALL ON FUNCTION public.finance_gst_purchase_register(date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.finance_gst_purchase_register(date, date) TO authenticated;
REVOKE ALL ON FUNCTION public.finance_hsn_summary(date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.finance_hsn_summary(date, date) TO authenticated;
REVOKE ALL ON FUNCTION public.finance_tds_payable_report(date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.finance_tds_payable_report(date, date) TO authenticated;

NOTIFY pgrst, 'reload schema';
