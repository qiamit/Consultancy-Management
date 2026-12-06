-- Finance: TDS deducted on a payment made, and the Vendor flag, in the ledger and the statements.
--
-- A payment made can now carry TDS, stored like the TDS on a receipt (tds_percent, tds_section,
-- tds_taxable_amount, tds_amount). transactions.amount stays the GROSS amount settled against the vendor's
-- bill; the money that leaves cash or bank is amount - TDS; the TDS is owed to the government.
--
-- finance_ledger (last defined in 20261201110100_finance_party_balances_ledger.sql):
--   Cash and bank ledgers count a payment made net of its TDS.
--   New tab 'tds_payable': TDS deducted per vendor.
--   Tab 'both' lists a party marked as vendor (clients.is_vendor) whose Company Type is not Vendor, as well
--   as Company Type Both.
-- finance_statement (last defined in 20261201110300_finance_statements_net_of_gst.sql):
--   Credit notes, sales debit notes, purchase bills and purchase debit notes count only when booked
--   (public.finance_document_booked), like tax invoices.
--   "Less payments made" is the cash paid (gross - TDS) and a liability row "TDS payable" carries the TDS,
--   so assets = liabilities + equity still holds.
-- Both keep their signature, security (invoker), search_path and grants. Changes no data. Safe to run again.

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

CREATE OR REPLACE FUNCTION public.finance_ledger(p_tab text)
RETURNS TABLE (party_id uuid, party_name text, balance numeric, balance_side text, detail text)
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
  WITH sale_due AS (
    SELECT b.client_id AS id,
      b.party_name || CASE WHEN b.archived THEN ' (archived)' ELSE '' END AS party_name,
      (b.company_type = 'Both' OR (COALESCE(c.is_vendor, false) AND b.company_type IS DISTINCT FROM 'Vendor')) AS both_sides,
      b.balance_amount AS balance, b.balance_side
    FROM public.finance_client_balances(NULL, NULL) b
    LEFT JOIN public.clients c ON c.id = b.client_id
    WHERE p_tab IN ('debtors', 'both')
  ), purchase_due AS (
    SELECT v.client_id AS id,
      v.party_name || CASE WHEN v.archived THEN ' (archived)' ELSE '' END AS party_name,
      (v.company_type = 'Both' OR (COALESCE(c.is_vendor, false) AND v.company_type IS DISTINCT FROM 'Vendor')) AS both_sides,
      v.balance_amount AS balance, v.balance_side
    FROM public.finance_vendor_balances(NULL, NULL) v
    LEFT JOIN public.clients c ON c.id = v.client_id
    WHERE p_tab IN ('creditors', 'both')
  ), tds AS (
    SELECT t.client_id, t.payment_flow, t.mode_of_payment, t.bank_account_id, t.amount,
      COALESCE(t.extra->>'book', '') AS book,
      public.finance_receipt_tds(t.amount, t.tds_amount, t.tds_taxable_amount, t.tds_percent) AS tds
    FROM public.transactions t
    WHERE p_tab IN ('tds_receivable', 'tds_payable', 'cash') OR p_tab LIKE 'bank:%'
  )
  SELECT s.id, s.party_name, s.balance, s.balance_side,
    CASE WHEN s.balance_side = 'Cr' THEN 'Advance received / credit balance' ELSE 'Sale outstanding' END::text
    FROM sale_due s WHERE p_tab = 'debtors' AND s.balance > 0.009
  UNION ALL
  SELECT p.id, p.party_name, p.balance, p.balance_side,
    CASE WHEN p.balance_side = 'Dr' THEN 'Advance paid to vendor' ELSE 'Purchase outstanding' END::text
    FROM purchase_due p WHERE p_tab = 'creditors' AND p.balance > 0.009
  UNION ALL
  SELECT s.id, s.party_name, s.balance, s.balance_side, 'Buyer and vendor'::text
    FROM sale_due s WHERE p_tab = 'both' AND s.both_sides AND s.balance > 0.009
  UNION ALL
  SELECT p.id, p.party_name, p.balance, p.balance_side, 'Buyer and vendor'::text
    FROM purchase_due p WHERE p_tab = 'both' AND p.both_sides AND p.balance > 0.009
  UNION ALL
  SELECT c.id, c.company_name, ROUND(SUM(t.tds), 2), 'Dr'::text, 'TDS receivable'::text
    FROM tds t
    JOIN public.clients c ON c.id = t.client_id
    WHERE p_tab = 'tds_receivable' AND t.payment_flow = 'in' AND t.tds > 0
    GROUP BY c.id, c.company_name
    HAVING SUM(t.tds) > 0.009
  UNION ALL
  SELECT c.id, c.company_name, ROUND(SUM(t.tds), 2), 'Cr'::text, 'TDS payable'::text
    FROM tds t
    JOIN public.clients c ON c.id = t.client_id
    WHERE p_tab = 'tds_payable' AND t.payment_flow = 'out' AND t.book = 'payment_made' AND t.tds > 0
    GROUP BY c.id, c.company_name
    HAVING SUM(t.tds) > 0.009
  UNION ALL
  SELECT NULL::uuid, 'Cash',
    ROUND(SUM(CASE WHEN t.payment_flow = 'in' THEN t.amount - t.tds WHEN t.book = 'payment_made' THEN t.tds - t.amount ELSE -t.amount END), 2),
    'Dr'::text, 'Cash ledger'::text
    FROM tds t
    WHERE p_tab = 'cash' AND t.mode_of_payment = 'cash'
  HAVING ABS(SUM(CASE WHEN t.payment_flow = 'in' THEN t.amount - t.tds WHEN t.book = 'payment_made' THEN t.tds - t.amount ELSE -t.amount END)) > 0.009
  UNION ALL
  SELECT a.id, a.account_name,
    ROUND(SUM(CASE WHEN t.payment_flow = 'in' THEN t.amount - t.tds WHEN t.book = 'payment_made' THEN t.tds - t.amount ELSE -t.amount END), 2),
    'Dr'::text, 'Bank ledger'::text
    FROM public.finance_bank_accounts a
    JOIN tds t ON t.bank_account_id = a.id
    WHERE a.is_active AND p_tab = 'bank:' || a.id::text
    GROUP BY a.id, a.account_name
    HAVING ABS(SUM(CASE WHEN t.payment_flow = 'in' THEN t.amount - t.tds WHEN t.book = 'payment_made' THEN t.tds - t.amount ELSE -t.amount END)) > 0.009
  UNION ALL
  SELECT NULL::uuid, 'Bank (account not assigned)',
    ROUND(SUM(CASE WHEN t.payment_flow = 'in' THEN t.amount - t.tds WHEN t.book = 'payment_made' THEN t.tds - t.amount ELSE -t.amount END), 2),
    'Dr'::text, 'Bank ledger'::text
    FROM tds t
    WHERE p_tab = 'bank:unassigned' AND t.mode_of_payment IN ('bank', 'neft_rtgs') AND t.bank_account_id IS NULL
  HAVING ABS(SUM(CASE WHEN t.payment_flow = 'in' THEN t.amount - t.tds WHEN t.book = 'payment_made' THEN t.tds - t.amount ELSE -t.amount END)) > 0.009
  ORDER BY 2;
$$;

CREATE OR REPLACE FUNCTION public.finance_statement(p_kind text, p_from date, p_to date)
RETURNS TABLE (section text, label text, amount numeric)
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
  WITH bounds AS (
    SELECT
      COALESCE(p_from, make_date(
        EXTRACT(year FROM CURRENT_DATE)::int - CASE WHEN EXTRACT(month FROM CURRENT_DATE) < 4 THEN 1 ELSE 0 END, 4, 1
      )) AS d1,
      COALESCE(p_to, CURRENT_DATE) AS d2
  ), docs AS (
    -- One row per document that carries GST: taxable value and GST, signed as they hit the books.
    SELECT 'invoice'::text AS kind, i.tax_date AS doc_date,
      COALESCE(i.grand_total, 0) - COALESCE(i.tax_total, 0) AS taxable, COALESCE(i.tax_total, 0) AS tax
      FROM public.finance_tax_invoices i
      WHERE public.finance_tax_invoice_booked(i.tax_status, i.extra)
    UNION ALL
    SELECT 'credit_note', n.credit_note_date,
      COALESCE(n.grand_total, 0) - COALESCE(n.tax_total, 0), COALESCE(n.tax_total, 0)
      FROM public.finance_credit_notes n
      WHERE public.finance_document_booked(n.credit_note_status, n.extra)
    UNION ALL
    SELECT 'sales_debit_note', sd.sales_debit_note_date,
      COALESCE(sd.grand_total, 0) - COALESCE(sd.tax_total, 0), COALESCE(sd.tax_total, 0)
      FROM public.finance_sales_debit_notes sd
      WHERE public.finance_document_booked(sd.sales_debit_note_status, sd.extra)
    UNION ALL
    SELECT 'purchase_bill', b.purchase_date,
      COALESCE(b.grand_total, 0) - COALESCE(b.tax_total, 0), COALESCE(b.tax_total, 0)
      FROM public.finance_purchase_bills b
      WHERE public.finance_document_booked(b.purchase_status, b.extra)
    UNION ALL
    SELECT 'purchase_debit_note', d.debit_note_date,
      COALESCE(d.grand_total, 0) - COALESCE(d.tax_total, 0), COALESCE(d.tax_total, 0)
      FROM public.finance_debit_notes d
      WHERE public.finance_document_booked(d.debit_note_status, d.extra)
    UNION ALL
    SELECT 'expense', e.expense_date, COALESCE(e.amount, 0), 0
      FROM public.finance_expenses e
      WHERE e.expense_status IS DISTINCT FROM 'cancelled'
  ), period AS (
    SELECT d.kind, SUM(d.taxable) AS taxable
      FROM docs d, bounds
      WHERE d.doc_date BETWEEN bounds.d1 AND bounds.d2
      GROUP BY d.kind
  ), todate AS (
    SELECT d.kind, SUM(d.taxable) AS taxable, SUM(d.tax) AS tax
      FROM docs d, bounds
      WHERE d.doc_date <= bounds.d2
      GROUP BY d.kind
  ), money AS (
    SELECT
      COALESCE(SUM(t.amount) FILTER (WHERE t.payment_flow = 'in'), 0) AS received_gross,
      COALESCE(SUM(public.finance_receipt_tds(t.amount, t.tds_amount, t.tds_taxable_amount, t.tds_percent))
        FILTER (WHERE t.payment_flow = 'in'), 0) AS tds,
      COALESCE(SUM(t.amount) FILTER (WHERE t.payment_flow = 'out' AND COALESCE(t.extra->>'book', '') = 'payment_made'), 0) AS paid,
      COALESCE(SUM(public.finance_receipt_tds(t.amount, t.tds_amount, t.tds_taxable_amount, t.tds_percent))
        FILTER (WHERE t.payment_flow = 'out' AND COALESCE(t.extra->>'book', '') = 'payment_made'), 0) AS paid_tds,
      COALESCE(SUM(t.amount) FILTER (WHERE t.payment_flow = 'out' AND COALESCE(t.extra->>'book', '') = 'refund'), 0) AS refunded,
      COALESCE(SUM(t.amount) FILTER (WHERE t.payment_flow = 'out'
        AND COALESCE(t.extra->>'book', '') NOT IN ('payment_made', 'refund')), 0) AS other_out
      FROM public.transactions t, bounds
      WHERE t.txn_date <= bounds.d2
  ), debtors AS (
    SELECT
      COALESCE(SUM(b.balance) FILTER (WHERE b.balance > 0), 0) AS due,
      COALESCE(-SUM(b.balance) FILTER (WHERE b.balance < 0), 0) AS advance,
      COALESCE(SUM(b.opening), 0) AS opening
      FROM bounds, LATERAL public.finance_client_balances(NULL, bounds.d2) b
      WHERE p_kind = 'balance_sheet'
  ), creditors AS (
    SELECT
      COALESCE(SUM(v.balance) FILTER (WHERE v.balance > 0), 0) AS due,
      COALESCE(-SUM(v.balance) FILTER (WHERE v.balance < 0), 0) AS advance,
      COALESCE(SUM(v.opening), 0) AS opening
      FROM bounds, LATERAL public.finance_vendor_balances(NULL, bounds.d2) v
      WHERE p_kind = 'balance_sheet'
  ), gst AS (
    SELECT
      COALESCE(SUM(CASE t.kind WHEN 'invoice' THEN t.tax WHEN 'sales_debit_note' THEN t.tax WHEN 'credit_note' THEN -t.tax ELSE 0 END), 0) AS output_gst,
      COALESCE(SUM(CASE t.kind WHEN 'purchase_bill' THEN t.tax WHEN 'purchase_debit_note' THEN -t.tax ELSE 0 END), 0) AS input_gst
      FROM todate t
  ), journals AS (
    SELECT a.account_type AS section, a.account_name AS label,
      SUM(CASE WHEN a.account_type IN ('asset', 'expense') THEN l.debit - l.credit ELSE l.credit - l.debit END)
        FILTER (WHERE a.account_type IN ('asset', 'liability', 'equity') OR j.journal_date >= bounds.d1) AS amount,
      SUM(CASE WHEN a.account_type = 'income' THEN l.credit - l.debit
               WHEN a.account_type = 'expense' THEN l.debit - l.credit ELSE 0 END) AS profit_todate
      FROM public.finance_journal_lines l
      JOIN public.finance_journals j ON j.id = l.journal_id
      JOIN public.finance_accounts a ON a.id = l.account_id
      CROSS JOIN bounds
      WHERE j.journal_date <= bounds.d2
      GROUP BY a.account_type, a.account_name
  ), profit AS (
    SELECT
      COALESCE((SELECT SUM(CASE t.kind
        WHEN 'invoice' THEN t.taxable WHEN 'sales_debit_note' THEN t.taxable WHEN 'credit_note' THEN -t.taxable
        WHEN 'purchase_bill' THEN -t.taxable WHEN 'purchase_debit_note' THEN t.taxable WHEN 'expense' THEN -t.taxable
        ELSE 0 END) FROM todate t), 0)
      + COALESCE((SELECT SUM(CASE WHEN j.section = 'income' THEN j.profit_todate
                                  WHEN j.section = 'expense' THEN -j.profit_todate ELSE 0 END) FROM journals j), 0) AS amount
  ), lines AS (
    -- Profit and loss
    SELECT 'income'::text AS section, 'Tax invoices (taxable value, GST excluded)'::text AS label,
      COALESCE((SELECT taxable FROM period WHERE kind = 'invoice'), 0) AS amount, true AS always
    UNION ALL
    SELECT 'income', 'Less credit notes (taxable value)',
      -COALESCE((SELECT taxable FROM period WHERE kind = 'credit_note'), 0), true
    UNION ALL
    SELECT 'income', 'Sales debit notes (taxable value)',
      COALESCE((SELECT taxable FROM period WHERE kind = 'sales_debit_note'), 0), true
    UNION ALL
    SELECT 'expense', 'Purchase bills (net of input GST)',
      COALESCE((SELECT taxable FROM period WHERE kind = 'purchase_bill'), 0), true
    UNION ALL
    SELECT 'expense', 'Less debit notes (net of input GST)',
      -COALESCE((SELECT taxable FROM period WHERE kind = 'purchase_debit_note'), 0), true
    UNION ALL
    SELECT 'expense', 'Expenses',
      COALESCE((SELECT taxable FROM period WHERE kind = 'expense'), 0), true
    -- Balance sheet: assets
    UNION ALL
    SELECT 'asset', 'Sundry debtors', (SELECT due FROM debtors), true
    UNION ALL
    SELECT 'asset', 'Advances to vendors', (SELECT advance FROM creditors), false
    UNION ALL
    SELECT 'asset', 'TDS receivable', (SELECT tds FROM money), true
    UNION ALL
    SELECT 'asset', 'Cash and bank receipts (net of TDS)', (SELECT received_gross - tds FROM money), true
    UNION ALL
    SELECT 'asset', 'Less payments made (net of TDS)', -(SELECT paid - paid_tds FROM money), true
    UNION ALL
    SELECT 'asset', 'Less refunds', -(SELECT refunded FROM money), true
    UNION ALL
    SELECT 'asset', 'Less expenses paid', -COALESCE((SELECT taxable FROM todate WHERE kind = 'expense'), 0), true
    UNION ALL
    SELECT 'asset', 'Less other payments (no book)', -(SELECT other_out FROM money), false
    UNION ALL
    SELECT 'asset', 'Suspense: payments with no book', (SELECT other_out FROM money), false
    UNION ALL
    SELECT 'asset', 'GST input credit (input GST more than output GST)',
      (SELECT GREATEST(0, input_gst - output_gst) FROM gst), false
    -- Balance sheet: liabilities
    UNION ALL
    SELECT 'liability', 'Sundry creditors', (SELECT due FROM creditors), true
    UNION ALL
    SELECT 'liability', 'Advances from customers', (SELECT advance FROM debtors), false
    UNION ALL
    SELECT 'liability', 'GST payable (output GST less input GST)',
      (SELECT GREATEST(0, output_gst - input_gst) FROM gst), true
    UNION ALL
    SELECT 'liability', 'TDS payable (deducted on payments made)', (SELECT paid_tds FROM money), false
    -- Balance sheet: equity
    UNION ALL
    SELECT 'equity', 'Party opening balances',
      (SELECT opening FROM debtors) - (SELECT opening FROM creditors), false
    UNION ALL
    SELECT 'equity', 'Profit and loss account (to date)', (SELECT amount FROM profit), true
    -- Manual journal
    UNION ALL
    SELECT j.section, 'Journal · ' || j.label, j.amount, false
      FROM journals j
  )
  SELECT l.section, l.label, ROUND(COALESCE(l.amount, 0), 2)
    FROM lines l
    WHERE (p_kind = 'profit_loss' AND l.section IN ('income', 'expense')
        OR p_kind = 'balance_sheet' AND l.section IN ('asset', 'liability', 'equity'))
      AND (l.always OR ROUND(COALESCE(l.amount, 0), 2) <> 0)
    ORDER BY l.section, l.label;
$$;

REVOKE ALL ON FUNCTION public.finance_ledger(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.finance_ledger(text) TO authenticated;
REVOKE ALL ON FUNCTION public.finance_statement(text, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.finance_statement(text, date, date) TO authenticated;

NOTIFY pgrst, 'reload schema';
