-- Finance: Profit and Loss without GST, and a Balance Sheet that agrees with it.
-- Replaces finance_statement (last defined in 20261013120000_f22_bank_accounts_tds_audit.sql).
-- Same signature, security (invoker), search_path and grants. Changes no data. Safe to run again.
--
-- Profit and Loss (p_from .. p_to; no dates = this financial year, 1 April to today):
--   GST collected on sales is a liability to the government and GST paid on purchases is input credit,
--   so neither is income or cost. Income and purchases are the TAXABLE VALUE = grand total - GST.
--   Income   = booked tax invoices (not cancelled, not draft) - credit notes + sales debit notes.
--   Expenses = purchase bills - purchase debit notes (both net of input GST) + expense vouchers.
--   Expense vouchers store one amount with no GST split, so the whole amount is cost.
--   Journal lines: income accounts count credit - debit, expense accounts count debit - credit.
--   (Before, every journal line was debit - credit, so a credit to an income account reduced income.)
--
-- Balance Sheet (everything dated on or before p_to):
--   Assets      Sundry debtors (party balances that are Dr, from finance_client_balances)
--               Advances to vendors (vendor balances that are Dr)
--               TDS receivable (TDS customers deducted on receipts)
--               Cash and bank = receipts net of TDS - payments made - refunds - expense vouchers
--               GST input credit, only when input GST is more than output GST
--   Liabilities Sundry creditors (vendor balances that are Cr, from finance_vendor_balances)
--               Advances from customers (party balances that are Cr)
--               GST payable = output GST - input GST, when positive
--   Equity      Party opening balances (the other side of the opening balances typed on parties)
--               Profit and loss account = income - expenses for all dates up to p_to
--   Journal lines: asset accounts debit - credit; liability and equity accounts credit - debit.
--   With these rows assets = liabilities + equity whenever every manual journal balances.
--
-- Not in the books, so not on the balance sheet: fixed assets and depreciation, capital introduced or
-- drawn, loans, opening cash / bank balances, GST and TDS paid to or refunded by the government, and
-- unpaid expenses (an expense voucher has no "payable" state, so it is treated as paid on its date).
-- These can only be entered through the manual journal, which shows here as "Journal · account".

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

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
      WHERE n.credit_note_status IS DISTINCT FROM 'cancelled'
    UNION ALL
    SELECT 'sales_debit_note', sd.sales_debit_note_date,
      COALESCE(sd.grand_total, 0) - COALESCE(sd.tax_total, 0), COALESCE(sd.tax_total, 0)
      FROM public.finance_sales_debit_notes sd
      WHERE sd.sales_debit_note_status IS DISTINCT FROM 'cancelled'
    UNION ALL
    SELECT 'purchase_bill', b.purchase_date,
      COALESCE(b.grand_total, 0) - COALESCE(b.tax_total, 0), COALESCE(b.tax_total, 0)
      FROM public.finance_purchase_bills b
      WHERE b.purchase_status IS DISTINCT FROM 'cancelled'
    UNION ALL
    SELECT 'purchase_debit_note', d.debit_note_date,
      COALESCE(d.grand_total, 0) - COALESCE(d.tax_total, 0), COALESCE(d.tax_total, 0)
      FROM public.finance_debit_notes d
      WHERE d.debit_note_status IS DISTINCT FROM 'cancelled'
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
    SELECT 'asset', 'Less payments made', -(SELECT paid FROM money), true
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

REVOKE ALL ON FUNCTION public.finance_statement(text, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.finance_statement(text, date, date) TO authenticated;

NOTIFY pgrst, 'reload schema';
