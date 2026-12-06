-- Finance: a draft credit note, debit note or purchase bill is not in the books.
--
-- Until now only a draft TAX INVOICE was left out (public.finance_tax_invoice_booked). Credit notes, sales
-- debit notes, purchase bills and purchase debit notes counted whenever they were not cancelled, because the
-- app created them with the status Draft. The app now creates them as Finalized, and Draft means the same on
-- every document: saved, not issued, not in any figure.
--
-- finance_document_booked(status, extra) is the one rule (the same test as finance_tax_invoice_booked):
--   not cancelled, and not (status_label = 'Draft' while the status is not 'accepted').
--
-- Functions replaced here; each keeps its signature, security (invoker), search_path and grants, and only
-- the "not cancelled" test on the four document kinds changes to finance_document_booked:
--   invoice_settlement_totals, invoice_settlements   (last defined in 20261009260000_f17_sales_debit_notes.sql)
--   purchase_outstanding_for, purchase_settlements   (20261009210000_f12_payments_made_debit_notes.sql)
--   finance_client_balances, finance_vendor_balances (20261201110100_finance_party_balances_ledger.sql)
-- product_stock (20261009270000_f18_inventory.sql): a draft invoice no longer reduces stock, and goods on a
--   booked purchase bill add to stock (stock = opening + purchased - sold). Still only when stock tracking
--   is switched on in Company Settings.
-- Changes no data. Safe to run again.

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

CREATE OR REPLACE FUNCTION public.finance_document_booked(p_status text, p_extra jsonb)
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

CREATE OR REPLACE FUNCTION public.invoice_settlement_totals(p_client_id uuid, p_invoice_number text)
RETURNS TABLE (received numeric, credited numeric, debited numeric)
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
  SELECT
    ROUND(GREATEST(0, COALESCE(r.received, 0) - COALESCE(rf.refunded, 0)), 2),
    ROUND(COALESCE(c.credited, 0), 2),
    ROUND(COALESCE(d.debited, 0), 2)
  FROM (SELECT 1) seed
  LEFT JOIN LATERAL (
    SELECT SUM(t.amount) AS received
    FROM public.transactions t
    WHERE t.payment_flow = 'in'
      AND t.client_id = p_client_id
      AND btrim(COALESCE(t.extra->>'invoice_reference_no', t.extra->>'against_invoice_no', ''))
        = btrim(COALESCE(p_invoice_number, ''))
  ) r ON true
  LEFT JOIN LATERAL (
    SELECT SUM(t.amount) AS refunded
    FROM public.transactions t
    WHERE t.payment_flow = 'out'
      AND COALESCE(t.extra->>'book', '') = 'refund'
      AND t.client_id = p_client_id
      AND btrim(COALESCE(t.extra->>'receipt_number', '')) IN (
        SELECT btrim(src.receipt_number)
        FROM public.transactions src
        WHERE src.payment_flow = 'in'
          AND src.client_id = p_client_id
          AND btrim(COALESCE(src.receipt_number, '')) <> ''
          AND btrim(COALESCE(src.extra->>'invoice_reference_no', src.extra->>'against_invoice_no', ''))
            = btrim(COALESCE(p_invoice_number, ''))
      )
  ) rf ON true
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
$$;

CREATE OR REPLACE FUNCTION public.invoice_settlements(p_client_id uuid, p_invoice_number text)
RETURNS TABLE (
  kind text,
  document_id uuid,
  document_number text,
  document_date date,
  amount numeric
)
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
  SELECT s.kind, s.document_id, s.document_number, s.document_date, s.amount
  FROM (
    SELECT 'receipt'::text AS kind, t.id, btrim(t.receipt_number), t.txn_date, ROUND(COALESCE(t.amount, 0), 2)
    FROM public.transactions t
    WHERE p_client_id IS NOT NULL
      AND btrim(COALESCE(p_invoice_number, '')) <> ''
      AND t.payment_flow = 'in'
      AND t.client_id = p_client_id
      AND btrim(COALESCE(t.extra->>'invoice_reference_no', t.extra->>'against_invoice_no', '')) = btrim(p_invoice_number)
      AND btrim(COALESCE(t.receipt_number, '')) <> ''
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
$$;

CREATE OR REPLACE FUNCTION public.purchase_outstanding_for(p_bill_ids uuid[])
RETURNS TABLE (bill_id uuid, outstanding numeric)
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
  SELECT
    b.id,
    ROUND(GREATEST(
      0,
      COALESCE(b.grand_total, 0) - COALESCE(p.paid, 0) - COALESCE(d.debited, 0)
    ), 2)
  FROM public.finance_purchase_bills b
  LEFT JOIN LATERAL (
    SELECT SUM(t.amount) AS paid
    FROM public.transactions t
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
$$;

CREATE OR REPLACE FUNCTION public.purchase_settlements(p_client_id uuid, p_bill_number text)
RETURNS TABLE (
  kind text,
  document_id uuid,
  document_number text,
  document_date date,
  amount numeric
)
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
  SELECT s.kind, s.document_id, s.document_number, s.document_date, s.amount
  FROM (
    SELECT
      'payment_made'::text AS kind,
      t.id AS document_id,
      btrim(t.receipt_number) AS document_number,
      t.txn_date AS document_date,
      ROUND(COALESCE(t.amount, 0), 2) AS amount
    FROM public.transactions t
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
$$;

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

CREATE OR REPLACE FUNCTION public.product_stock()
RETURNS TABLE (
  product_id uuid,
  item_name text,
  item_category text,
  hsn_code text,
  sale_price numeric,
  purchase_price numeric,
  stock_on_hand numeric,
  low_stock_alert numeric,
  low_stock boolean
)
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
  WITH settings AS (
    SELECT
      COALESCE(inventory_track_from, 'none') AS track_from,
      COALESCE(inventory_warn_low_stock, true) AS warn
    FROM public.lab_settings
    WHERE id = '00000000-0000-0000-0000-000000000001'
  ),
  sold AS (
    SELECT
      btrim(COALESCE(l.extra->>'item_code', l.item_description, '')) AS key,
      SUM(COALESCE(l.qty, 0)) AS qty
    FROM public.finance_tax_invoice_lines l
    JOIN public.finance_tax_invoices i ON i.id = l.tax_invoice_id
    WHERE public.finance_tax_invoice_booked(i.tax_status, i.extra)
      AND (SELECT track_from FROM settings) = 'invoice'
    GROUP BY 1
  ),
  bought AS (
    SELECT
      btrim(COALESCE(l.extra->>'item_code', l.item_description, '')) AS key,
      SUM(COALESCE(l.qty, 0)) AS qty
    FROM public.finance_purchase_bill_lines l
    JOIN public.finance_purchase_bills b ON b.id = l.purchase_bill_id
    WHERE public.finance_document_booked(b.purchase_status, b.extra)
      AND (SELECT track_from FROM settings) = 'invoice'
    GROUP BY 1
  ),
  moved AS (
    SELECT p.id,
      COALESCE((SELECT SUM(s.qty) FROM sold s
        WHERE s.key <> '' AND (s.key = btrim(COALESCE(p.item_code, '')) OR s.key = btrim(COALESCE(p.item_name, '')))), 0) AS sold_qty,
      COALESCE((SELECT SUM(b.qty) FROM bought b
        WHERE b.key <> '' AND (b.key = btrim(COALESCE(p.item_code, '')) OR b.key = btrim(COALESCE(p.item_name, '')))), 0) AS bought_qty
    FROM public.products_services_master p
    WHERE p.archived_at IS NULL
  )
  SELECT
    p.id,
    p.item_name,
    COALESCE(p.item_category, ''),
    COALESCE(p.hsn_code, ''),
    ROUND(COALESCE(p.sale_price, 0), 2),
    ROUND(COALESCE(p.purchase_price, 0), 2),
    ROUND(COALESCE(p.opening_stock, 0) + m.bought_qty - m.sold_qty, 2),
    ROUND(COALESCE(p.low_stock_alert, 0), 2),
    (SELECT warn FROM settings)
      AND ROUND(COALESCE(p.opening_stock, 0) + m.bought_qty - m.sold_qty, 2) <= ROUND(COALESCE(p.low_stock_alert, 0), 2)
  FROM public.products_services_master p
  JOIN moved m ON m.id = p.id
  WHERE p.archived_at IS NULL
  ORDER BY p.item_name;
$$;

REVOKE ALL ON FUNCTION public.finance_document_booked(text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.finance_document_booked(text, jsonb) TO authenticated;
REVOKE ALL ON FUNCTION public.invoice_settlement_totals(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.invoice_settlement_totals(uuid, text) TO authenticated;
REVOKE ALL ON FUNCTION public.invoice_settlements(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.invoice_settlements(uuid, text) TO authenticated;
REVOKE ALL ON FUNCTION public.purchase_outstanding_for(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.purchase_outstanding_for(uuid[]) TO authenticated;
REVOKE ALL ON FUNCTION public.purchase_settlements(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.purchase_settlements(uuid, text) TO authenticated;
REVOKE ALL ON FUNCTION public.finance_client_balances(uuid, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.finance_client_balances(uuid, date) TO authenticated;
REVOKE ALL ON FUNCTION public.finance_vendor_balances(uuid, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.finance_vendor_balances(uuid, date) TO authenticated;
REVOKE ALL ON FUNCTION public.product_stock() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.product_stock() TO authenticated;

NOTIFY pgrst, 'reload schema';
