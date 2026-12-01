-- Finance: ONE balance per party, used by Ledger, the receipt form and the balance sheet.
--
-- finance_client_balances(p_client_id, p_as_of) is the single place a customer's balance is worked out:
--   balance = opening balance (Dr adds, Cr subtracts)
--           + tax invoices (booked: not cancelled, not draft)   [invoice value, GST included]
--           + sales debit notes
--           - credit notes
--           - receipts, GROSS (the amount settled, i.e. cash received plus TDS the customer deducted)
--           + refunds paid back to the customer
--   A positive balance is Dr (the customer owes us). A negative balance is Cr (advance received or
--   credit due to the customer) and is reported as Cr, never hidden as 0.
--   p_client_id NULL = every party, plus one row "Party not linked" for documents with no party.
--   p_as_of NULL = all documents; a date = documents dated on or before it (opening balance always counts).
--
-- finance_vendor_balances(p_client_id, p_as_of) is the same idea for the purchase side:
--   balance = opening balance of a party whose type is Vendor (Cr adds, Dr subtracts)
--           + purchase bills - purchase debit notes - payments made.   Positive = Cr (we owe the vendor).
--   An opening balance belongs to one side only: type Vendor -> purchase side, every other type -> sale side.
--
-- finance_receivables_reconciliation(p_client_id) ties the per-invoice figures to the balance:
--   balance = opening + open_invoices - on_account
--   open_invoices = sum of the per-invoice outstanding (the figure the invoice list and ageing show).
--   on_account    = credit not applied to an open invoice: receipts not linked to an invoice, the part of a
--                   receipt above the invoice it names, receipts against a draft or cancelled invoice and
--                   credit notes that name no invoice; less sales debit notes and refunds that name no invoice.
--
-- finance_ledger (last defined in 20261013120000_f22_bank_accounts_tds_audit.sql) is replaced so that
-- Debtors / Creditors / Both read these functions, and every TDS figure uses finance_receipt_tds.
-- Same signature, security (invoker), search_path and grants. Changes no data. Safe to run again.

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

CREATE OR REPLACE FUNCTION public.finance_client_balances(
  p_client_id uuid DEFAULT NULL,
  p_as_of date DEFAULT NULL
)
RETURNS TABLE (
  client_id uuid,
  party_name text,
  company_type text,
  archived boolean,
  opening numeric,
  invoiced numeric,
  debit_notes numeric,
  credit_notes numeric,
  received numeric,
  refunded numeric,
  balance numeric,
  balance_amount numeric,
  balance_side text
)
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
  WITH parties AS (
    SELECT c.id,
      COALESCE(NULLIF(btrim(c.company_name), ''), 'Unnamed party') AS party_name,
      c.company_type,
      c.archived_at IS NOT NULL AS archived,
      CASE
        WHEN lower(btrim(COALESCE(c.company_type, ''))) = 'vendor' THEN 0
        ELSE GREATEST(0, COALESCE(c.opening_balance, 0))
          * CASE WHEN lower(btrim(COALESCE(c.balance_type, ''))) = 'cr' THEN -1 ELSE 1 END
      END AS opening
    FROM public.clients c
    WHERE p_client_id IS NULL OR c.id = p_client_id
    UNION ALL
    SELECT NULL::uuid, 'Party not linked', NULL::text, false, 0
    WHERE p_client_id IS NULL
  ), inv AS (
    SELECT i.client_id, SUM(COALESCE(i.grand_total, 0)) AS amount
    FROM public.finance_tax_invoices i
    WHERE public.finance_tax_invoice_booked(i.tax_status, i.extra)
      AND (p_client_id IS NULL OR i.client_id = p_client_id)
      AND (p_as_of IS NULL OR i.tax_date <= p_as_of)
    GROUP BY i.client_id
  ), sdn AS (
    SELECT sd.client_id, SUM(COALESCE(sd.grand_total, 0)) AS amount
    FROM public.finance_sales_debit_notes sd
    WHERE sd.sales_debit_note_status IS DISTINCT FROM 'cancelled'
      AND (p_client_id IS NULL OR sd.client_id = p_client_id)
      AND (p_as_of IS NULL OR sd.sales_debit_note_date <= p_as_of)
    GROUP BY sd.client_id
  ), cn AS (
    SELECT n.client_id, SUM(COALESCE(n.grand_total, 0)) AS amount
    FROM public.finance_credit_notes n
    WHERE n.credit_note_status IS DISTINCT FROM 'cancelled'
      AND (p_client_id IS NULL OR n.client_id = p_client_id)
      AND (p_as_of IS NULL OR n.credit_note_date <= p_as_of)
    GROUP BY n.client_id
  ), rec AS (
    SELECT t.client_id, SUM(COALESCE(t.amount, 0)) AS amount
    FROM public.transactions t
    WHERE t.payment_flow = 'in'
      AND (p_client_id IS NULL OR t.client_id = p_client_id)
      AND (p_as_of IS NULL OR t.txn_date <= p_as_of)
    GROUP BY t.client_id
  ), ref AS (
    SELECT t.client_id, SUM(COALESCE(t.amount, 0)) AS amount
    FROM public.transactions t
    WHERE t.payment_flow = 'out'
      AND COALESCE(t.extra->>'book', '') = 'refund'
      AND (p_client_id IS NULL OR t.client_id = p_client_id)
      AND (p_as_of IS NULL OR t.txn_date <= p_as_of)
    GROUP BY t.client_id
  ), summed AS (
    SELECT p.id, p.party_name, p.company_type, p.archived,
      ROUND(p.opening, 2) AS opening,
      ROUND(COALESCE(inv.amount, 0), 2) AS invoiced,
      ROUND(COALESCE(sdn.amount, 0), 2) AS debit_notes,
      ROUND(COALESCE(cn.amount, 0), 2) AS credit_notes,
      ROUND(COALESCE(rec.amount, 0), 2) AS received,
      ROUND(COALESCE(ref.amount, 0), 2) AS refunded
    FROM parties p
    LEFT JOIN inv ON inv.client_id IS NOT DISTINCT FROM p.id
    LEFT JOIN sdn ON sdn.client_id IS NOT DISTINCT FROM p.id
    LEFT JOIN cn ON cn.client_id IS NOT DISTINCT FROM p.id
    LEFT JOIN rec ON rec.client_id IS NOT DISTINCT FROM p.id
    LEFT JOIN ref ON ref.client_id IS NOT DISTINCT FROM p.id
  ), balanced AS (
    SELECT s.*, s.opening + s.invoiced + s.debit_notes - s.credit_notes - s.received + s.refunded AS balance
    FROM summed s
  )
  SELECT b.id, b.party_name, b.company_type, b.archived,
    b.opening, b.invoiced, b.debit_notes, b.credit_notes, b.received, b.refunded,
    b.balance, ABS(b.balance), CASE WHEN b.balance < 0 THEN 'Cr' ELSE 'Dr' END
  FROM balanced b
  WHERE b.id IS NOT NULL
     OR b.invoiced <> 0 OR b.debit_notes <> 0 OR b.credit_notes <> 0 OR b.received <> 0 OR b.refunded <> 0
  ORDER BY b.party_name, b.id;
$$;

CREATE OR REPLACE FUNCTION public.finance_vendor_balances(
  p_client_id uuid DEFAULT NULL,
  p_as_of date DEFAULT NULL
)
RETURNS TABLE (
  client_id uuid,
  party_name text,
  company_type text,
  archived boolean,
  opening numeric,
  billed numeric,
  debit_notes numeric,
  paid numeric,
  balance numeric,
  balance_amount numeric,
  balance_side text
)
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
  WITH parties AS (
    SELECT c.id,
      COALESCE(NULLIF(btrim(c.company_name), ''), 'Unnamed party') AS party_name,
      c.company_type,
      c.archived_at IS NOT NULL AS archived,
      CASE
        WHEN lower(btrim(COALESCE(c.company_type, ''))) = 'vendor' THEN
          GREATEST(0, COALESCE(c.opening_balance, 0))
            * CASE WHEN lower(btrim(COALESCE(c.balance_type, ''))) = 'cr' THEN 1 ELSE -1 END
        ELSE 0
      END AS opening
    FROM public.clients c
    WHERE p_client_id IS NULL OR c.id = p_client_id
    UNION ALL
    SELECT NULL::uuid, 'Party not linked', NULL::text, false, 0
    WHERE p_client_id IS NULL
  ), bills AS (
    SELECT b.client_id, SUM(COALESCE(b.grand_total, 0)) AS amount
    FROM public.finance_purchase_bills b
    WHERE b.purchase_status IS DISTINCT FROM 'cancelled'
      AND (p_client_id IS NULL OR b.client_id = p_client_id)
      AND (p_as_of IS NULL OR b.purchase_date <= p_as_of)
    GROUP BY b.client_id
  ), dn AS (
    SELECT d.client_id, SUM(COALESCE(d.grand_total, 0)) AS amount
    FROM public.finance_debit_notes d
    WHERE d.debit_note_status IS DISTINCT FROM 'cancelled'
      AND (p_client_id IS NULL OR d.client_id = p_client_id)
      AND (p_as_of IS NULL OR d.debit_note_date <= p_as_of)
    GROUP BY d.client_id
  ), paid AS (
    SELECT t.client_id, SUM(COALESCE(t.amount, 0)) AS amount
    FROM public.transactions t
    WHERE t.payment_flow = 'out'
      AND COALESCE(t.extra->>'book', '') = 'payment_made'
      AND (p_client_id IS NULL OR t.client_id = p_client_id)
      AND (p_as_of IS NULL OR t.txn_date <= p_as_of)
    GROUP BY t.client_id
  ), summed AS (
    SELECT p.id, p.party_name, p.company_type, p.archived,
      ROUND(p.opening, 2) AS opening,
      ROUND(COALESCE(bills.amount, 0), 2) AS billed,
      ROUND(COALESCE(dn.amount, 0), 2) AS debit_notes,
      ROUND(COALESCE(paid.amount, 0), 2) AS paid
    FROM parties p
    LEFT JOIN bills ON bills.client_id IS NOT DISTINCT FROM p.id
    LEFT JOIN dn ON dn.client_id IS NOT DISTINCT FROM p.id
    LEFT JOIN paid ON paid.client_id IS NOT DISTINCT FROM p.id
  ), balanced AS (
    SELECT s.*, s.opening + s.billed - s.debit_notes - s.paid AS balance
    FROM summed s
  )
  SELECT b.id, b.party_name, b.company_type, b.archived,
    b.opening, b.billed, b.debit_notes, b.paid,
    b.balance, ABS(b.balance), CASE WHEN b.balance < 0 THEN 'Dr' ELSE 'Cr' END
  FROM balanced b
  WHERE b.id IS NOT NULL OR b.billed <> 0 OR b.debit_notes <> 0 OR b.paid <> 0
  ORDER BY b.party_name, b.id;
$$;

CREATE OR REPLACE FUNCTION public.finance_receivables_reconciliation(p_client_id uuid DEFAULT NULL)
RETURNS TABLE (
  client_id uuid,
  party_name text,
  opening numeric,
  open_invoices numeric,
  on_account numeric,
  balance numeric,
  balance_side text
)
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
  WITH b AS (
    SELECT * FROM public.finance_client_balances(p_client_id, NULL)
  ), o AS (
    SELECT i.client_id,
      SUM(ROUND(GREATEST(0, COALESCE(i.grand_total, 0) - t.received - t.credited + t.debited), 2)) AS open_invoices
    FROM public.finance_tax_invoices i
    CROSS JOIN LATERAL public.invoice_settlement_totals(i.client_id, i.tax_invoice_number) t
    WHERE public.finance_tax_invoice_booked(i.tax_status, i.extra)
      AND btrim(COALESCE(i.tax_invoice_number, '')) <> ''
      AND (p_client_id IS NULL OR i.client_id = p_client_id)
    GROUP BY i.client_id
  )
  SELECT b.client_id, b.party_name, b.opening,
    ROUND(COALESCE(o.open_invoices, 0), 2),
    ROUND(b.opening + COALESCE(o.open_invoices, 0) - b.balance, 2),
    b.balance, b.balance_side
  FROM b
  LEFT JOIN o ON o.client_id IS NOT DISTINCT FROM b.client_id
  WHERE b.opening <> 0 OR COALESCE(o.open_invoices, 0) <> 0 OR b.balance <> 0
  ORDER BY b.party_name, b.client_id;
$$;

CREATE OR REPLACE FUNCTION public.finance_ledger(p_tab text)
RETURNS TABLE (party_id uuid, party_name text, balance numeric, balance_side text, detail text)
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
  WITH sale_due AS (
    SELECT b.client_id AS id,
      b.party_name || CASE WHEN b.archived THEN ' (archived)' ELSE '' END AS party_name,
      b.company_type, b.balance_amount AS balance, b.balance_side
    FROM public.finance_client_balances(NULL, NULL) b
    WHERE p_tab IN ('debtors', 'both')
  ), purchase_due AS (
    SELECT v.client_id AS id,
      v.party_name || CASE WHEN v.archived THEN ' (archived)' ELSE '' END AS party_name,
      v.company_type, v.balance_amount AS balance, v.balance_side
    FROM public.finance_vendor_balances(NULL, NULL) v
    WHERE p_tab IN ('creditors', 'both')
  ), tds AS (
    SELECT t.client_id, t.payment_flow, t.mode_of_payment, t.bank_account_id, t.amount,
      public.finance_receipt_tds(t.amount, t.tds_amount, t.tds_taxable_amount, t.tds_percent) AS tds
    FROM public.transactions t
    WHERE p_tab IN ('tds_receivable', 'cash') OR p_tab LIKE 'bank:%'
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
    FROM sale_due s WHERE p_tab = 'both' AND s.company_type = 'Both' AND s.balance > 0.009
  UNION ALL
  SELECT p.id, p.party_name, p.balance, p.balance_side, 'Buyer and vendor'::text
    FROM purchase_due p WHERE p_tab = 'both' AND p.company_type = 'Both' AND p.balance > 0.009
  UNION ALL
  SELECT c.id, c.company_name, ROUND(SUM(t.tds), 2), 'Dr'::text, 'TDS receivable'::text
    FROM tds t
    JOIN public.clients c ON c.id = t.client_id
    WHERE p_tab = 'tds_receivable' AND t.payment_flow = 'in' AND t.tds > 0
    GROUP BY c.id, c.company_name
    HAVING SUM(t.tds) > 0.009
  UNION ALL
  SELECT NULL::uuid, 'Cash',
    ROUND(SUM(CASE WHEN t.payment_flow = 'in' THEN t.amount - t.tds ELSE -t.amount END), 2),
    'Dr'::text, 'Cash ledger'::text
    FROM tds t
    WHERE p_tab = 'cash' AND t.mode_of_payment = 'cash'
  HAVING ABS(SUM(CASE WHEN t.payment_flow = 'in' THEN t.amount - t.tds ELSE -t.amount END)) > 0.009
  UNION ALL
  SELECT a.id, a.account_name,
    ROUND(SUM(CASE WHEN t.payment_flow = 'in' THEN t.amount - t.tds ELSE -t.amount END), 2),
    'Dr'::text, 'Bank ledger'::text
    FROM public.finance_bank_accounts a
    JOIN tds t ON t.bank_account_id = a.id
    WHERE a.is_active AND p_tab = 'bank:' || a.id::text
    GROUP BY a.id, a.account_name
    HAVING ABS(SUM(CASE WHEN t.payment_flow = 'in' THEN t.amount - t.tds ELSE -t.amount END)) > 0.009
  UNION ALL
  SELECT NULL::uuid, 'Bank (account not assigned)',
    ROUND(SUM(CASE WHEN t.payment_flow = 'in' THEN t.amount - t.tds ELSE -t.amount END), 2),
    'Dr'::text, 'Bank ledger'::text
    FROM tds t
    WHERE p_tab = 'bank:unassigned' AND t.mode_of_payment IN ('bank', 'neft_rtgs') AND t.bank_account_id IS NULL
  HAVING ABS(SUM(CASE WHEN t.payment_flow = 'in' THEN t.amount - t.tds ELSE -t.amount END)) > 0.009
  ORDER BY 2;
$$;

REVOKE ALL ON FUNCTION public.finance_client_balances(uuid, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.finance_client_balances(uuid, date) TO authenticated;
REVOKE ALL ON FUNCTION public.finance_vendor_balances(uuid, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.finance_vendor_balances(uuid, date) TO authenticated;
REVOKE ALL ON FUNCTION public.finance_receivables_reconciliation(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.finance_receivables_reconciliation(uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.finance_ledger(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.finance_ledger(text) TO authenticated;

NOTIFY pgrst, 'reload schema';
