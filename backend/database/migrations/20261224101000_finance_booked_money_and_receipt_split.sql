-- Receipts, payments and refunds in the books (audit of 23 Dec 2026).
--
-- 1. A receipt, payment or refund counts in balances, ledgers, TDS and statements only when it is booked: not
--    Draft, Rejected, Expired or Cancelled. Until now a draft receipt already lowered the client's balance.
--    (Every transaction saved so far is Finalized, so no figure changes with this migration.)
-- 2. One receipt can settle several invoices: transactions.extra.allocations = [{"invoice": "...", "amount": n}].
--    A receipt without allocations settles the one invoice it names with its full amount, as before.
--
-- Every function below keeps its name, arguments and columns.

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

CREATE OR REPLACE FUNCTION public.finance_money_booked(p_extra jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT lower(btrim(COALESCE(p_extra->>'status_label', ''))) NOT IN ('draft', 'rejected', 'expired', 'cancelled');
$$;

-- The one source of booked money for every report. security_invoker: the reader's own rights apply.
CREATE OR REPLACE VIEW public.finance_booked_transactions
WITH (security_invoker = true) AS
SELECT t.*
  FROM public.transactions t
 WHERE public.finance_money_booked(t.extra);

-- What each booked receipt puts on which invoice. refunded = the part of that amount given back later: a refund
-- first uses the part of the receipt that is on no invoice, the rest is shared over its invoices.
CREATE OR REPLACE VIEW public.finance_receipt_allocations
WITH (security_invoker = true) AS
SELECT t.id AS receipt_id,
       t.client_id,
       btrim(t.receipt_number) AS receipt_number,
       t.txn_date,
       a.invoice_number,
       a.amount,
       CASE WHEN a.total > 0
         THEN GREATEST(0, COALESCE(rf.refunded, 0) - GREATEST(0, t.amount - a.total)) * a.amount / a.total
         ELSE 0 END AS refunded
  FROM public.finance_booked_transactions t
 CROSS JOIN LATERAL (
   SELECT p.invoice_number, p.amount, SUM(p.amount) OVER () AS total
     FROM (
       SELECT btrim(e.item->>'invoice') AS invoice_number, (e.item->>'amount')::numeric AS amount
         FROM jsonb_array_elements(CASE WHEN jsonb_typeof(t.extra->'allocations') = 'array'
                                        THEN t.extra->'allocations' ELSE '[]'::jsonb END) AS e(item)
       UNION ALL
       SELECT btrim(COALESCE(t.extra->>'invoice_reference_no', t.extra->>'against_invoice_no', '')), t.amount
        WHERE jsonb_typeof(t.extra->'allocations') IS DISTINCT FROM 'array'
     ) p
    WHERE COALESCE(p.invoice_number, '') <> ''
 ) a
  LEFT JOIN LATERAL (
   SELECT SUM(r.amount) AS refunded
     FROM public.finance_booked_transactions r
    WHERE r.payment_flow = 'out'
      AND COALESCE(r.extra->>'book', '') = 'refund'
      AND r.client_id = t.client_id
      AND btrim(COALESCE(t.receipt_number, '')) <> ''
      AND btrim(COALESCE(r.extra->>'receipt_number', '')) = btrim(t.receipt_number)
 ) rf ON true
 WHERE t.payment_flow = 'in';

REVOKE ALL ON public.finance_booked_transactions, public.finance_receipt_allocations FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.finance_booked_transactions, public.finance_receipt_allocations TO authenticated, service_role;

-- A split that does not add up is refused in the database, whoever writes it.
CREATE OR REPLACE FUNCTION public.finance_check_receipt_allocations()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_split jsonb := NEW.extra->'allocations';
  v_total numeric;
BEGIN
  IF v_split IS NULL OR jsonb_typeof(v_split) = 'null' THEN
    RETURN NEW;
  END IF;
  IF NEW.payment_flow <> 'in' OR jsonb_typeof(v_split) <> 'array' OR jsonb_array_length(v_split) = 0 THEN
    RAISE EXCEPTION 'Only a receipt can be split over invoices.';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_split) e
              WHERE btrim(COALESCE(e->>'invoice', '')) = ''
                 OR COALESCE(e->>'amount', '') !~ '^\d+(\.\d+)?$'
                 OR (e->>'amount')::numeric <= 0) THEN
    RAISE EXCEPTION 'Every invoice of the split needs a number and an amount above zero.';
  END IF;
  IF (SELECT COUNT(*) <> COUNT(DISTINCT btrim(e->>'invoice')) FROM jsonb_array_elements(v_split) e) THEN
    RAISE EXCEPTION 'The same invoice is in the split twice.';
  END IF;
  SELECT SUM((e->>'amount')::numeric) INTO v_total FROM jsonb_array_elements(v_split) e;
  IF v_total > NEW.amount + 0.009 THEN
    RAISE EXCEPTION 'The amounts on the invoices (%) are more than the receipt (%).', ROUND(v_total, 2), ROUND(NEW.amount, 2);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_receipt_allocations ON public.transactions;
CREATE TRIGGER trg_receipt_allocations BEFORE INSERT OR UPDATE OF extra, amount, payment_flow ON public.transactions
  FOR EACH ROW EXECUTE FUNCTION public.finance_check_receipt_allocations();

CREATE OR REPLACE FUNCTION public.invoice_settlement_totals(p_client_id uuid, p_invoice_number text)
 RETURNS TABLE(received numeric, credited numeric, debited numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT
    ROUND(GREATEST(0, COALESCE(r.received, 0)), 2),
    ROUND(COALESCE(c.credited, 0), 2),
    ROUND(COALESCE(d.debited, 0), 2)
  FROM (SELECT 1) seed
  LEFT JOIN LATERAL (
    -- What receipts put on this invoice, less what was refunded from them.
    SELECT SUM(a.amount - a.refunded) AS received
    FROM public.finance_receipt_allocations a
    WHERE a.client_id = p_client_id
      AND a.invoice_number = btrim(COALESCE(p_invoice_number, ''))
  ) r ON true
  LEFT JOIN LATERAL (
    SELECT SUM(cn.grand_total) AS credited
    FROM public.finance_credit_notes cn
    WHERE cn.client_id = p_client_id
      AND public.finance_document_booked(cn.credit_note_status, cn.extra)
      AND btrim(COALESCE(cn.extra->>'reference_no', '')) = btrim(COALESCE(p_invoice_number, ''))
  ) c ON true
  LEFT JOIN LATERAL (
    SELECT SUM(sd.grand_total) AS debited
    FROM public.finance_sales_debit_notes sd
    WHERE sd.client_id = p_client_id
      AND public.finance_document_booked(sd.sales_debit_note_status, sd.extra)
      AND btrim(COALESCE(sd.extra->>'reference_no', '')) = btrim(COALESCE(p_invoice_number, ''))
  ) d ON true;
$function$;

CREATE OR REPLACE FUNCTION public.invoice_settlements(p_client_id uuid, p_invoice_number text)
 RETURNS TABLE(kind text, document_id uuid, document_number text, document_date date, amount numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT s.kind, s.document_id, s.document_number, s.document_date, s.amount
  FROM (
    SELECT 'receipt'::text AS kind, a.receipt_id, a.receipt_number, a.txn_date, ROUND(a.amount, 2)
    FROM public.finance_receipt_allocations a
    WHERE p_client_id IS NOT NULL
      AND btrim(COALESCE(p_invoice_number, '')) <> ''
      AND a.client_id = p_client_id
      AND a.invoice_number = btrim(p_invoice_number)
      AND COALESCE(a.receipt_number, '') <> ''
    UNION ALL
    SELECT 'credit_note'::text, cn.id, btrim(cn.credit_note_number), cn.credit_note_date, ROUND(COALESCE(cn.grand_total, 0), 2)
    FROM public.finance_credit_notes cn
    WHERE p_client_id IS NOT NULL
      AND btrim(COALESCE(p_invoice_number, '')) <> ''
      AND cn.client_id = p_client_id
      AND public.finance_document_booked(cn.credit_note_status, cn.extra)
      AND btrim(COALESCE(cn.extra->>'reference_no', '')) = btrim(p_invoice_number)
    UNION ALL
    SELECT 'sales_debit_note'::text, sd.id, btrim(sd.sales_debit_note_number), sd.sales_debit_note_date, ROUND(COALESCE(sd.grand_total, 0), 2)
    FROM public.finance_sales_debit_notes sd
    WHERE p_client_id IS NOT NULL
      AND btrim(COALESCE(p_invoice_number, '')) <> ''
      AND sd.client_id = p_client_id
      AND public.finance_document_booked(sd.sales_debit_note_status, sd.extra)
      AND btrim(COALESCE(sd.extra->>'reference_no', '')) = btrim(p_invoice_number)
  ) s(kind, document_id, document_number, document_date, amount)
  ORDER BY s.document_date DESC NULLS LAST, s.document_number DESC
  LIMIT 50;
$function$;

CREATE OR REPLACE FUNCTION public.purchase_outstanding_for(p_bill_ids uuid[])
 RETURNS TABLE(bill_id uuid, outstanding numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT
    b.id,
    ROUND(GREATEST(
      0,
      COALESCE(b.grand_total, 0) - COALESCE(p.paid, 0) - COALESCE(d.debited, 0)
    ), 2)
  FROM public.finance_purchase_bills b
  LEFT JOIN LATERAL (
    SELECT SUM(t.amount) AS paid
    FROM public.finance_booked_transactions t
    WHERE t.payment_flow = 'out'
      AND COALESCE(t.extra->>'book', '') = 'payment_made'
      AND t.client_id = b.client_id
      AND btrim(COALESCE(t.extra->>'purchase_bill_number', '')) = btrim(b.purchase_bill_number)
  ) p ON true
  LEFT JOIN LATERAL (
    SELECT SUM(dn.grand_total) AS debited
    FROM public.finance_debit_notes dn
    WHERE dn.client_id = b.client_id
      AND public.finance_document_booked(dn.debit_note_status, dn.extra)
      AND btrim(COALESCE(dn.extra->>'reference_no', '')) = btrim(b.purchase_bill_number)
  ) d ON true
  WHERE p_bill_ids IS NOT NULL
    AND cardinality(p_bill_ids) BETWEEN 1 AND 200
    AND b.id = ANY (p_bill_ids);
$function$;

CREATE OR REPLACE FUNCTION public.purchase_settlements(p_client_id uuid, p_bill_number text)
 RETURNS TABLE(kind text, document_id uuid, document_number text, document_date date, amount numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT s.kind, s.document_id, s.document_number, s.document_date, s.amount
  FROM (
    SELECT
      'payment_made'::text AS kind,
      t.id AS document_id,
      btrim(t.receipt_number) AS document_number,
      t.txn_date AS document_date,
      ROUND(COALESCE(t.amount, 0), 2) AS amount
    FROM public.finance_booked_transactions t
    WHERE p_client_id IS NOT NULL
      AND btrim(COALESCE(p_bill_number, '')) <> ''
      AND t.payment_flow = 'out'
      AND COALESCE(t.extra->>'book', '') = 'payment_made'
      AND t.client_id = p_client_id
      AND btrim(COALESCE(t.extra->>'purchase_bill_number', '')) = btrim(p_bill_number)
      AND btrim(COALESCE(t.receipt_number, '')) <> ''
    UNION ALL
    SELECT
      'debit_note'::text,
      dn.id,
      btrim(dn.debit_note_number),
      dn.debit_note_date,
      ROUND(COALESCE(dn.grand_total, 0), 2)
    FROM public.finance_debit_notes dn
    WHERE p_client_id IS NOT NULL
      AND btrim(COALESCE(p_bill_number, '')) <> ''
      AND dn.client_id = p_client_id
      AND public.finance_document_booked(dn.debit_note_status, dn.extra)
      AND btrim(COALESCE(dn.extra->>'reference_no', '')) = btrim(p_bill_number)
      AND btrim(COALESCE(dn.debit_note_number, '')) <> ''
  ) s
  ORDER BY s.document_date DESC NULLS LAST, s.document_number DESC
  LIMIT 50;
$function$;

CREATE OR REPLACE FUNCTION public.finance_client_balances(p_client_id uuid DEFAULT NULL::uuid, p_as_of date DEFAULT NULL::date)
 RETURNS TABLE(client_id uuid, party_name text, company_type text, archived boolean, opening numeric, invoiced numeric, debit_notes numeric, credit_notes numeric, received numeric, refunded numeric, balance numeric, balance_amount numeric, balance_side text)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
    WHERE public.finance_document_booked(sd.sales_debit_note_status, sd.extra)
      AND (p_client_id IS NULL OR sd.client_id = p_client_id)
      AND (p_as_of IS NULL OR sd.sales_debit_note_date <= p_as_of)
    GROUP BY sd.client_id
  ), cn AS (
    SELECT n.client_id, SUM(COALESCE(n.grand_total, 0)) AS amount
    FROM public.finance_credit_notes n
    WHERE public.finance_document_booked(n.credit_note_status, n.extra)
      AND (p_client_id IS NULL OR n.client_id = p_client_id)
      AND (p_as_of IS NULL OR n.credit_note_date <= p_as_of)
    GROUP BY n.client_id
  ), rec AS (
    SELECT t.client_id, SUM(COALESCE(t.amount, 0)) AS amount
    FROM public.finance_booked_transactions t
    WHERE t.payment_flow = 'in'
      AND (p_client_id IS NULL OR t.client_id = p_client_id)
      AND (p_as_of IS NULL OR t.txn_date <= p_as_of)
    GROUP BY t.client_id
  ), ref AS (
    SELECT t.client_id, SUM(COALESCE(t.amount, 0)) AS amount
    FROM public.finance_booked_transactions t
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
$function$;

CREATE OR REPLACE FUNCTION public.finance_vendor_balances(p_client_id uuid DEFAULT NULL::uuid, p_as_of date DEFAULT NULL::date)
 RETURNS TABLE(client_id uuid, party_name text, company_type text, archived boolean, opening numeric, billed numeric, debit_notes numeric, paid numeric, balance numeric, balance_amount numeric, balance_side text)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
    WHERE public.finance_document_booked(b.purchase_status, b.extra)
      AND (p_client_id IS NULL OR b.client_id = p_client_id)
      AND (p_as_of IS NULL OR b.purchase_date <= p_as_of)
    GROUP BY b.client_id
  ), dn AS (
    SELECT d.client_id, SUM(COALESCE(d.grand_total, 0)) AS amount
    FROM public.finance_debit_notes d
    WHERE public.finance_document_booked(d.debit_note_status, d.extra)
      AND (p_client_id IS NULL OR d.client_id = p_client_id)
      AND (p_as_of IS NULL OR d.debit_note_date <= p_as_of)
    GROUP BY d.client_id
  ), paid AS (
    SELECT t.client_id, SUM(COALESCE(t.amount, 0)) AS amount
    FROM public.finance_booked_transactions t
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
$function$;

CREATE OR REPLACE FUNCTION public.finance_ledger(p_tab text)
 RETURNS TABLE(party_id uuid, party_name text, balance numeric, balance_side text, detail text)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
    FROM public.finance_booked_transactions t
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
$function$;

CREATE OR REPLACE FUNCTION public.finance_statement(p_kind text, p_from date, p_to date)
 RETURNS TABLE(section text, label text, amount numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
      FROM public.finance_booked_transactions t, bounds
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
$function$;

CREATE OR REPLACE FUNCTION public.finance_tds_report(p_from date, p_to date)
 RETURNS TABLE(txn_date date, pan text, party_name text, tds_section text, taxable_amount numeric, tds_amount numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT t.txn_date::date,
    COALESCE(c.pan, ''),
    COALESCE(NULLIF(btrim(c.company_name), ''), 'Unlinked party'),
    COALESCE(NULLIF(btrim(t.tds_section), ''), 'Section not recorded'),
    ROUND(COALESCE(t.tds_taxable_amount, t.amount, 0), 2),
    public.finance_receipt_tds(t.amount, t.tds_amount, t.tds_taxable_amount, t.tds_percent)
  FROM public.finance_booked_transactions t
  LEFT JOIN public.clients c ON c.id = t.client_id
  WHERE t.payment_flow = 'in'
    AND public.finance_receipt_tds(t.amount, t.tds_amount, t.tds_taxable_amount, t.tds_percent) > 0
    AND t.txn_date BETWEEN COALESCE(p_from, CURRENT_DATE) AND COALESCE(p_to, CURRENT_DATE)
  ORDER BY t.txn_date, c.company_name, t.receipt_number;
$function$;

CREATE OR REPLACE FUNCTION public.finance_tds_payable_report(p_from date, p_to date)
 RETURNS TABLE(txn_date date, pan text, party_name text, tds_section text, taxable_amount numeric, tds_amount numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT t.txn_date::date,
    COALESCE(c.pan, ''),
    COALESCE(NULLIF(btrim(c.company_name), ''), 'Unlinked party'),
    COALESCE(NULLIF(btrim(t.tds_section), ''), 'Section not recorded'),
    ROUND(COALESCE(t.tds_taxable_amount, t.amount, 0), 2),
    public.finance_receipt_tds(t.amount, t.tds_amount, t.tds_taxable_amount, t.tds_percent)
  FROM public.finance_booked_transactions t
  LEFT JOIN public.clients c ON c.id = t.client_id
  WHERE t.payment_flow = 'out'
    AND COALESCE(t.extra->>'book', '') = 'payment_made'
    AND public.finance_receipt_tds(t.amount, t.tds_amount, t.tds_taxable_amount, t.tds_percent) > 0
    AND t.txn_date BETWEEN COALESCE(p_from, CURRENT_DATE) AND COALESCE(p_to, CURRENT_DATE)
  ORDER BY t.txn_date, c.company_name, t.receipt_number;
$function$;

CREATE OR REPLACE FUNCTION public.finance_report(p_report text, p_from date, p_to date)
 RETURNS TABLE(label text, party_name text, document_number text, amount numeric, tax_amount numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
  FROM public.finance_booked_transactions t
  LEFT JOIN public.clients c ON c.id = t.client_id
  CROSS JOIN bounds
  WHERE p_report = 'tds_receivable'
    AND t.payment_flow = 'in'
    AND public.finance_receipt_tds(t.amount, t.tds_amount, t.tds_taxable_amount, t.tds_percent) > 0
    AND t.txn_date BETWEEN bounds.d1 AND bounds.d2
  ORDER BY 1, 2, 3;
$function$;

NOTIFY pgrst, 'reload schema';
