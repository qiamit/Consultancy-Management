-- Finance tests: numbering, saving, balances, receipt split, books lock. Run as supabase_admin against a
-- database that has every migration (never against the live one: it takes numbers, although it rolls back):
--   psql -v ON_ERROR_STOP=1 -f backend/database/tests/finance.sql
-- Everything runs in one transaction and is rolled back. It stops at the first check that fails.

BEGIN;

CREATE FUNCTION pg_temp.eq(p_what text, p_got anyelement, p_want anyelement) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_got IS DISTINCT FROM p_want THEN
    RAISE EXCEPTION 'FAIL: %: got %, expected %', p_what, p_got, p_want;
  END IF;
  RAISE NOTICE 'PASS: %', p_what;
END $$;

-- Runs a statement that must be refused, with the given words in the error.
CREATE FUNCTION pg_temp.refused(p_what text, p_sql text, p_words text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_message text;
BEGIN
  BEGIN
    EXECUTE p_sql;
  EXCEPTION WHEN others THEN
    v_message := SQLERRM;
  END;
  IF v_message IS NULL THEN RAISE EXCEPTION 'FAIL: %: it was allowed', p_what; END IF;
  IF position(lower(p_words) IN lower(v_message)) = 0 THEN
    RAISE EXCEPTION 'FAIL: %: refused with another error: %', p_what, v_message;
  END IF;
  RAISE NOTICE 'PASS: %', p_what;
END $$;

CREATE FUNCTION pg_temp.sign_in(p_user uuid, p_aal text) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated', 'aal', p_aal)::text, true);
$$;

-- An invoice of one line. The client's figure is the taxable value; GST is 18%.
CREATE FUNCTION pg_temp.invoice(p_client uuid, p_date date, p_taxable numeric, p_number text DEFAULT NULL, p_label text DEFAULT 'Invoice')
RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.save_finance_document('TAX_INVOICE', NULL,
    jsonb_build_object('tax_invoice_number', p_number, 'tax_date', p_date, 'valid_until_date', p_date, 'client_id', p_client,
      'invoice_type', 'service', 'tax_status', 'pending', 'subtotal', p_taxable, 'tax_total', p_taxable * 0.18,
      'grand_total', p_taxable * 1.18, 'extra', jsonb_build_object('status_label', p_label)),
    jsonb_build_array(jsonb_build_object('sort_order', 1, 'item_description', 'Consultancy', 'unit_of_item', 'Nos', 'qty', 1,
      'unit_rate', p_taxable, 'line_discount', '0', 'gst_rate', '18', 'line_subtotal', p_taxable, 'line_tax', p_taxable * 0.18,
      'line_total', p_taxable * 1.18, 'extra', '{}'::jsonb)),
    p_number IS NULL);
$$;

CREATE FUNCTION pg_temp.receipt(p_client uuid, p_date date, p_amount numeric, p_extra jsonb) RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO public.transactions (client_id, amount, txn_date, status, payment_flow, mode_of_payment, receipt_number, extra)
  VALUES (p_client, p_amount, p_date, 'completed', 'in', 'bank', public.next_document_number('PAYMENT_RECEIPT', p_date), p_extra)
  RETURNING id;
$$;

-- A number of this financial year's invoice series, whenever the tests run.
CREATE FUNCTION pg_temp.no(p_digits text) RETURNS text LANGUAGE sql AS $$
  SELECT public.document_prefix_for_year('QE/20-21/SL-', public.finance_year_start((now() AT TIME ZONE 'Asia/Kolkata')::date)) || p_digits;
$$;

GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO authenticated;

-- People: an admin, a finance clerk, somebody without finance. Clients: two.
INSERT INTO auth.users (id, email) VALUES
  ('00000000-0000-4000-8000-00000000f001', 'fin-admin@example.invalid'),
  ('00000000-0000-4000-8000-00000000f002', 'fin-clerk@example.invalid'),
  ('00000000-0000-4000-8000-00000000f003', 'fin-none@example.invalid');
INSERT INTO public.user_profiles (id, email, full_name, role, status) VALUES
  ('00000000-0000-4000-8000-00000000f001', 'fin-admin@example.invalid', 'Admin', 'admin', 'Active'),
  ('00000000-0000-4000-8000-00000000f002', 'fin-clerk@example.invalid', 'Clerk', 'staff', 'Active'),
  ('00000000-0000-4000-8000-00000000f003', 'fin-none@example.invalid', 'Nobody', 'staff', 'Active')
ON CONFLICT (id) DO UPDATE SET role = EXCLUDED.role, status = 'Active', designation = NULL, department_name = NULL, division = NULL;
INSERT INTO public.module_access_rules (subject_type, subject_key, module_key, access_level) VALUES
  ('user', '00000000-0000-4000-8000-00000000f002', '/finance', 'edit'),
  ('user', '00000000-0000-4000-8000-00000000f003', '/bis', 'edit');
INSERT INTO public.clients (id, company_name) VALUES
  ('00000000-0000-4000-8000-00000000fc01', 'Finance Test Client One'),
  ('00000000-0000-4000-8000-00000000fc02', 'Finance Test Client Two');

-- The series the live app uses, with numbers that somebody typed by hand further on.
UPDATE public.document_series SET prefix = pg_temp.no(''), next_number = 330, pad_width = 3 WHERE doc_type = 'TAX_INVOICE';
UPDATE public.document_series SET prefix = 'PR', next_number = 1, pad_width = 3 WHERE doc_type = 'PAYMENT_RECEIPT';
UPDATE public.document_series SET prefix = 'QE/EST-', next_number = 300, pad_width = 3 WHERE doc_type = 'QUOTATION';

SELECT pg_temp.eq('financial year of 31 March', public.finance_year_start('2027-03-31'), 2026);
SELECT pg_temp.eq('financial year of 1 April', public.finance_year_start('2027-04-01'), 2027);
SELECT pg_temp.eq('year label moves on', public.document_prefix_for_year('QE/26-27/SL-', 2027), 'QE/27-28/SL-');
SELECT pg_temp.eq('long year label moves on', public.document_prefix_for_year('QE/2026-27/SL-', 2027), 'QE/2027-28/SL-');
SELECT pg_temp.eq('a prefix without a year stays', public.document_prefix_for_year('QE/EST-', 2027), 'QE/EST-');
SELECT pg_temp.eq('two numbers that are not a year stay', public.document_prefix_for_year('A/12-14/', 2027), 'A/12-14/');

SET LOCAL ROLE authenticated;

-- 1) Numbers ---------------------------------------------------------------------------------------------
SELECT pg_temp.sign_in('00000000-0000-4000-8000-00000000f003', 'aal1');
SELECT pg_temp.refused('no number without finance rights', $q$SELECT public.next_document_number('TAX_INVOICE')$q$, 'No edit access');
SELECT pg_temp.eq('no preview without finance rights', public.peek_document_number('TAX_INVOICE', current_date), NULL::text);

SELECT pg_temp.sign_in('00000000-0000-4000-8000-00000000f002', 'aal1');
SELECT pg_temp.invoice('00000000-0000-4000-8000-00000000fc01', current_date, 1000, pg_temp.no('330'));
SELECT pg_temp.invoice('00000000-0000-4000-8000-00000000fc01', current_date, 1000, lower(pg_temp.no('331')));
SELECT pg_temp.eq('preview skips used numbers', public.peek_document_number('TAX_INVOICE', current_date), pg_temp.no('332'));
SELECT pg_temp.eq('a saved invoice takes that number',
  pg_temp.invoice('00000000-0000-4000-8000-00000000fc01', current_date, 1000)->>'number', pg_temp.no('332'));
SELECT pg_temp.eq('the next one follows', public.peek_document_number('TAX_INVOICE', current_date), pg_temp.no('333'));
SELECT pg_temp.eq('old one-argument call still works', public.next_document_number('TAX_INVOICE') = pg_temp.no('333'), true);
SELECT pg_temp.eq('an unused last number goes back',
  public.release_document_number('TAX_INVOICE', (SELECT public.next_document_number('TAX_INVOICE', current_date))), true);
SELECT pg_temp.eq('a number in use does not go back', public.release_document_number('TAX_INVOICE', pg_temp.no('332')), false);

-- A failed save burns no number.
SELECT set_config('t.before', public.peek_document_number('TAX_INVOICE', current_date), true);
SELECT pg_temp.refused('an unknown field is refused', $q$SELECT public.save_finance_document('TAX_INVOICE', NULL,
  '{"notes":"x","no_such_field":1}', '[{"item_description":"x"}]', true)$q$, 'no_such_field');
SELECT pg_temp.refused('a document without lines is refused', $q$SELECT public.save_finance_document('TAX_INVOICE', NULL,
  '{"notes":"x"}', '[]', true)$q$, 'at least one line');
SELECT pg_temp.eq('a failed save takes no number', public.peek_document_number('TAX_INVOICE', current_date), current_setting('t.before'));

RESET ROLE;
-- Financial year: the series still carries last year's label, today is in the new year.
UPDATE public.document_series SET prefix = 'QE/' || to_char(public.finance_year_start(current_date) % 100 - 1, 'FM00') || '-'
  || to_char(public.finance_year_start(current_date) % 100, 'FM00') || '/PI-', next_number = 306, pad_width = 3 WHERE doc_type = 'PROFORMA';
SET LOCAL ROLE authenticated;
SELECT pg_temp.eq('the new financial year starts at 1', public.next_document_number('PROFORMA', current_date),
  public.document_prefix_for_year('QE/20-21/PI-', public.finance_year_start(current_date)) || '001');
SELECT pg_temp.eq('and goes on from there', public.next_document_number('PROFORMA', current_date),
  public.document_prefix_for_year('QE/20-21/PI-', public.finance_year_start(current_date)) || '002');
SELECT pg_temp.eq('a document of a closed year keeps that year', public.next_document_number('PROFORMA', make_date(public.finance_year_start(current_date), 3, 31)),
  public.document_prefix_for_year('QE/20-21/PI-', public.finance_year_start(current_date) - 1) || '001');
SELECT pg_temp.eq('and leaves the running series alone', public.next_document_number('PROFORMA', current_date),
  public.document_prefix_for_year('QE/20-21/PI-', public.finance_year_start(current_date)) || '003');
SELECT pg_temp.eq('a series without a year goes on', public.next_document_number('QUOTATION', '2030-01-01'), 'QE/EST-300');

-- 2) Saving ----------------------------------------------------------------------------------------------
SELECT set_config('t.inv', (SELECT id::text FROM public.finance_tax_invoices WHERE tax_invoice_number = pg_temp.no('332')), true);
SELECT set_config('t.line', (SELECT id::text FROM public.finance_tax_invoice_lines WHERE tax_invoice_id = current_setting('t.inv')::uuid), true);
SELECT public.save_finance_document('TAX_INVOICE', current_setting('t.inv')::uuid,
  jsonb_build_object('tax_invoice_number', pg_temp.no('332'), 'notes', 'Thank you'),
  '[{"sort_order":1,"item_description":"Consultancy","unit_of_item":"Nos","qty":1,"unit_rate":1000,"line_discount":"0","gst_rate":"18","line_subtotal":1000,"line_tax":180,"line_total":1180,"extra":{}}]');
SELECT pg_temp.eq('unchanged lines are left alone',
  (SELECT id::text FROM public.finance_tax_invoice_lines WHERE tax_invoice_id = current_setting('t.inv')::uuid), current_setting('t.line'));
SELECT pg_temp.eq('only the given fields change',
  (SELECT notes || '|' || grand_total::numeric(12,2) FROM public.finance_tax_invoices WHERE id = current_setting('t.inv')::uuid), 'Thank you|1180.00');
SELECT pg_temp.refused('a bad line keeps the old lines', format($q$SELECT public.save_finance_document('TAX_INVOICE', %L,
  '{"tax_invoice_number":"HALF","notes":"half"}', '[{"sort_order":1,"item_description":"x","qty":"abc"}]')$q$, current_setting('t.inv')), 'invalid input');
SELECT pg_temp.eq('nothing of the failed save stays',
  (SELECT i.notes || '|' || count(l.*) FROM public.finance_tax_invoices i JOIN public.finance_tax_invoice_lines l ON l.tax_invoice_id = i.id
    WHERE i.id = current_setting('t.inv')::uuid GROUP BY i.notes), 'Thank you|1');
SELECT pg_temp.sign_in('00000000-0000-4000-8000-00000000f003', 'aal1');
SELECT pg_temp.refused('no save without finance rights', format($q$SELECT public.save_finance_document('TAX_INVOICE', %L,
  '{"tax_invoice_number":"X"}', '[{"item_description":"x"}]')$q$, current_setting('t.inv')), 'could not be saved');
SELECT pg_temp.sign_in('00000000-0000-4000-8000-00000000f002', 'aal1');

-- 3) Receipts --------------------------------------------------------------------------------------------
SELECT pg_temp.invoice('00000000-0000-4000-8000-00000000fc02', '2026-10-01', 1000, 'T-1');
SELECT pg_temp.invoice('00000000-0000-4000-8000-00000000fc02', '2026-10-02', 2000, 'T-2');
SELECT pg_temp.invoice('00000000-0000-4000-8000-00000000fc02', '2026-10-03', 5000, 'T-3', 'Draft');
CREATE FUNCTION pg_temp.due(p_number text) RETURNS numeric LANGUAGE sql AS $$
  SELECT outstanding FROM public.client_invoice_balances('00000000-0000-4000-8000-00000000fc02') WHERE invoice_number = p_number;
$$;
CREATE FUNCTION pg_temp.balance() RETURNS numeric LANGUAGE sql AS $$
  SELECT balance FROM public.finance_client_balances('00000000-0000-4000-8000-00000000fc02');
$$;
SELECT pg_temp.eq('a draft invoice is not in the balance', pg_temp.balance(), 3540.00);
SELECT pg_temp.receipt('00000000-0000-4000-8000-00000000fc02', '2026-10-05', 500,
  '{"status_label":"Draft","invoice_reference_no":"T-1"}');
SELECT pg_temp.eq('a draft receipt changes no invoice', pg_temp.due('T-1'), 1180.00);
SELECT pg_temp.eq('a draft receipt changes no balance', pg_temp.balance(), 3540.00);
SELECT pg_temp.receipt('00000000-0000-4000-8000-00000000fc02', '2026-10-06', 180,
  '{"status_label":"Finalized","invoice_reference_no":"T-1"}');
SELECT pg_temp.eq('a receipt on one invoice, as before', pg_temp.due('T-1'), 1000.00);

SELECT set_config('t.split', pg_temp.receipt('00000000-0000-4000-8000-00000000fc02', '2026-10-07', 3000,
  '{"status_label":"Finalized","invoice_reference_no":"T-1, T-2","allocations":[{"invoice":"T-1","amount":1000},{"invoice":"T-2","amount":1500}]}')::text, true);
SELECT pg_temp.eq('a split receipt settles the first invoice', pg_temp.due('T-1'), 0.00);
SELECT pg_temp.eq('and part of the second', pg_temp.due('T-2'), 860.00);
SELECT pg_temp.eq('the balance takes the whole receipt', pg_temp.balance(), 360.00);
SELECT pg_temp.eq('the invoice shows its own part of the receipt',
  (SELECT amount FROM public.invoice_settlements('00000000-0000-4000-8000-00000000fc02', 'T-2')), 1500.00);
SELECT pg_temp.refused('a split above the receipt is refused', $q$SELECT pg_temp.receipt('00000000-0000-4000-8000-00000000fc02', '2026-10-08', 100,
  '{"allocations":[{"invoice":"T-1","amount":60},{"invoice":"T-2","amount":60}]}')$q$, 'more than the receipt');
SELECT pg_temp.refused('the same invoice twice is refused', $q$SELECT pg_temp.receipt('00000000-0000-4000-8000-00000000fc02', '2026-10-08', 100,
  '{"allocations":[{"invoice":"T-1","amount":10},{"invoice":"T-1","amount":10}]}')$q$, 'twice');

-- Refund of 1000 on the split receipt: 500 was on no invoice, the other 500 comes back on T-1 and T-2 as 200 and 300.
INSERT INTO public.transactions (client_id, amount, txn_date, status, payment_flow, mode_of_payment, receipt_number, extra)
SELECT client_id, 1000, '2026-10-20', 'completed', 'out', 'bank', 'RF-T1', jsonb_build_object('book', 'refund', 'status_label', 'Finalized', 'receipt_number', receipt_number)
  FROM public.transactions WHERE id = current_setting('t.split')::uuid;
SELECT pg_temp.eq('a refund reopens the first invoice', pg_temp.due('T-1'), 200.00);
SELECT pg_temp.eq('and the second in proportion', pg_temp.due('T-2'), 1160.00);
SELECT pg_temp.eq('open invoices tie to the balance',
  (SELECT open_invoices - on_account + opening = balance FROM public.finance_receivables_reconciliation('00000000-0000-4000-8000-00000000fc02')), true);
SELECT pg_temp.eq('balance after the refund', pg_temp.balance(), 1360.00);

-- 4) Books lock ------------------------------------------------------------------------------------------
UPDATE public.finance_period_lock SET locked_until = '2026-10-31';
SELECT pg_temp.eq('only an admin sets the lock', public.finance_locked_until(), NULL::date);
SELECT pg_temp.sign_in('00000000-0000-4000-8000-00000000f001', 'aal2');
UPDATE public.finance_period_lock SET locked_until = '2026-10-31';
SELECT pg_temp.eq('an admin sets the lock', public.finance_locked_until(), '2026-10-31'::date);
SELECT pg_temp.refused('no lock on days to come', $q$UPDATE public.finance_period_lock SET locked_until = current_date + 2$q$, 'still to come');
SELECT pg_temp.refused('no new invoice in a locked month', $q$SELECT pg_temp.invoice('00000000-0000-4000-8000-00000000fc02', '2026-10-31', 1, 'T-9')$q$, 'Books are locked');
SELECT pg_temp.refused('no change of amount', $q$UPDATE public.finance_tax_invoices SET grand_total = 1 WHERE tax_invoice_number = 'T-1'$q$, 'Books are locked');
SELECT pg_temp.refused('no move out of the month', $q$UPDATE public.finance_tax_invoices SET tax_date = '2026-11-02' WHERE tax_invoice_number = 'T-1'$q$, 'Books are locked');
SELECT pg_temp.refused('no cancelling', $q$UPDATE public.finance_tax_invoices SET tax_status = 'cancelled' WHERE tax_invoice_number = 'T-1'$q$, 'Books are locked');
SELECT pg_temp.refused('no change of a line', $q$UPDATE public.finance_tax_invoice_lines SET qty = 2 WHERE tax_invoice_id = (SELECT id FROM public.finance_tax_invoices WHERE tax_invoice_number = 'T-1')$q$, 'Books are locked');
UPDATE public.finance_tax_invoices SET notes = 'Sent by post', tax_status = 'accepted' WHERE tax_invoice_number = 'T-1';
SELECT pg_temp.eq('notes and an open status can change', (SELECT notes FROM public.finance_tax_invoices WHERE tax_invoice_number = 'T-1'), 'Sent by post');
DELETE FROM public.finance_tax_invoices WHERE tax_invoice_number = 'T-3';
SELECT pg_temp.eq('a draft can still go', (SELECT count(*)::int FROM public.finance_tax_invoices WHERE tax_invoice_number = 'T-3'), 0);
SELECT pg_temp.eq('an open month takes invoices',
  pg_temp.invoice('00000000-0000-4000-8000-00000000fc02', '2026-11-01', 1, 'T-10')->>'number', 'T-10');
SELECT pg_temp.refused('an issued invoice is never deleted', $q$DELETE FROM public.finance_tax_invoices WHERE tax_invoice_number = 'T-10'$q$, 'Cancel it instead');

-- Payments have a lock of their own: the bank is entered long after the GST return.
SELECT pg_temp.eq('payments stay open under the GST lock',
  pg_temp.receipt('00000000-0000-4000-8000-00000000fc02', '2026-10-30', 1, '{}') IS NOT NULL, true);
SELECT pg_temp.refused('no payments lock on days to come', $q$UPDATE public.finance_period_lock SET money_locked_until = current_date + 2$q$, 'still to come');
UPDATE public.finance_period_lock SET money_locked_until = '2026-10-31';
SELECT pg_temp.refused('no new receipt in a locked month', $q$SELECT pg_temp.receipt('00000000-0000-4000-8000-00000000fc02', '2026-10-31', 1, '{}')$q$, 'Books are locked');
SELECT pg_temp.refused('no delete of a receipt', format($q$DELETE FROM public.transactions WHERE id = %L$q$, current_setting('t.split')), 'Books are locked');
SELECT pg_temp.refused('no rejecting of a receipt', format($q$UPDATE public.transactions SET extra = extra || '{"status_label":"Rejected"}' WHERE id = %L$q$, current_setting('t.split')), 'Books are locked');

RESET ROLE;
SELECT pg_temp.eq('line items have a history',
  (SELECT count(*) > 0 FROM public.audit_log WHERE table_name = 'finance_tax_invoice_lines'), true);
SELECT pg_temp.eq('the lock has a history',
  (SELECT count(*)::int FROM public.audit_log WHERE table_name = 'finance_period_lock'), 2);

ROLLBACK;
