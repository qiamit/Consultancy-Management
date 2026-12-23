-- Books lock and issued documents (audit of 23 Dec 2026).
--
-- 1. Books lock, with two dates, because a GST return is filed long before the bank is entered:
--    * "GST Documents Locked Till" (locked_until): invoices, credit and debit notes and purchase bills;
--    * "Payments Locked Till" (money_locked_until): receipts, payments, refunds, expenses and journals.
--    Once an admin sets a date, nothing dated on or before it can be added, changed, cancelled or deleted, by
--    anyone, from any screen or connector. Empty = no lock, which is how both start. Notes, contact details and
--    a status that does not touch the books can still change.
-- 2. An issued tax invoice, credit note or sales debit note cannot be deleted, only cancelled, so its number is
--    never lost from the GST return. The screens already did this; now the database does too.
-- 3. Line items of finance documents get a change history, like the documents themselves.

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

CREATE TABLE IF NOT EXISTS public.finance_period_lock (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  locked_until date,
  money_locked_until date,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid
);
INSERT INTO public.finance_period_lock (id) VALUES (true) ON CONFLICT DO NOTHING;

ALTER TABLE public.finance_period_lock ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.finance_period_lock FROM PUBLIC, anon, authenticated;
GRANT SELECT, UPDATE ON public.finance_period_lock TO authenticated;
GRANT ALL ON public.finance_period_lock TO service_role;
DROP POLICY IF EXISTS finance_period_lock_select ON public.finance_period_lock;
CREATE POLICY finance_period_lock_select ON public.finance_period_lock FOR SELECT TO authenticated
  USING ((SELECT public.app_is_admin()) OR (SELECT public.app_can_view(VARIADIC public.app_finance_money_view_paths())));
DROP POLICY IF EXISTS finance_period_lock_update ON public.finance_period_lock;
CREATE POLICY finance_period_lock_update ON public.finance_period_lock FOR UPDATE TO authenticated
  USING ((SELECT public.app_is_admin())) WITH CHECK ((SELECT public.app_is_admin()));

CREATE OR REPLACE FUNCTION public.finance_period_lock_stamp()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF GREATEST(NEW.locked_until, NEW.money_locked_until) > (now() AT TIME ZONE 'Asia/Kolkata')::date THEN
    RAISE EXCEPTION 'The books cannot be locked for days that are still to come.';
  END IF;
  NEW.updated_at := now();
  NEW.updated_by := auth.uid();
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_finance_period_lock_stamp ON public.finance_period_lock;
CREATE TRIGGER trg_finance_period_lock_stamp BEFORE UPDATE ON public.finance_period_lock
  FOR EACH ROW EXECUTE FUNCTION public.finance_period_lock_stamp();
DROP TRIGGER IF EXISTS zz_audit_row_change ON public.finance_period_lock;
CREATE TRIGGER zz_audit_row_change AFTER INSERT OR DELETE OR UPDATE ON public.finance_period_lock
  FOR EACH ROW EXECUTE FUNCTION public.audit_row_change();

-- Read by the guards below for every user, whatever their Module Access. p_part: 'gst' or 'money'.
CREATE OR REPLACE FUNCTION public.finance_locked_until(p_part text DEFAULT 'gst')
RETURNS date
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT CASE p_part WHEN 'money' THEN money_locked_until ELSE locked_until END FROM public.finance_period_lock;
$$;
REVOKE ALL ON FUNCTION public.finance_locked_until(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.finance_locked_until(text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.finance_raise_period_locked(p_part text, p_until date)
RETURNS void
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_part = 'money' THEN
    RAISE EXCEPTION 'Books are locked up to %. A payment, expense or journal dated on or before that day cannot be added, changed or deleted. Ask an admin to change Payments Locked Till in Finance Reports.',
      to_char(p_until, 'DD Mon YYYY') USING ERRCODE = 'P0001';
  END IF;
  RAISE EXCEPTION 'Books are locked up to %. A document dated on or before that day cannot be added, changed, cancelled or deleted. Raise a credit or debit note with today''s date, or ask an admin to change GST Documents Locked Till in Finance Reports.',
    to_char(p_until, 'DD Mon YYYY') USING ERRCODE = 'P0001';
END;
$$;

-- Is this row in the books? Money has no status column (p_status_col = '').
CREATE OR REPLACE FUNCTION public.finance_row_booked(p_row jsonb, p_status_col text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT CASE WHEN p_status_col = '' THEN public.finance_money_booked(p_row->'extra')
              ELSE public.finance_document_booked(p_row->>p_status_col, p_row->'extra') END;
$$;

-- What the books see of a row: everything except wording, contacts and a status that leaves it booked.
CREATE OR REPLACE FUNCTION public.finance_book_facts(p_row jsonb, p_status_col text)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT (p_row - ARRAY['updated_at', 'notes', 'terms_and_conditions', 'bank_details', 'seal_and_sign', 'scope_of_work',
                        'valid_until_date', 'description', 'extra', p_status_col])
    || jsonb_build_object(
         'extra', jsonb_strip_nulls(COALESCE(p_row->'extra', '{}'::jsonb)
           - ARRAY['status_label', 'remarks', 'contact_person', 'contact_email', 'contact_mobile', 'payment_terms',
                   'signature_text', 'signature_image_path']),
         'booked', public.finance_row_booked(p_row, p_status_col));
$$;

-- False for a draft only: a draft is in no return, so the lock leaves it alone. A cancelled document holds a number.
CREATE OR REPLACE FUNCTION public.finance_row_locks(p_row jsonb, p_status_col text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT p_row IS NOT NULL
     AND (COALESCE(p_row->>p_status_col, '') = 'cancelled' OR public.finance_row_booked(p_row, p_status_col));
$$;

-- Documents: TG_ARGV[0] = date column, [1] = status column ('' when it has none), [2] = which lock ('gst', 'money').
CREATE OR REPLACE FUNCTION public.finance_period_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_until date := public.finance_locked_until(TG_ARGV[2]);
  v_old jsonb;
  v_new jsonb;
BEGIN
  IF v_until IS NOT NULL THEN
    IF TG_OP <> 'INSERT' THEN v_old := to_jsonb(OLD); END IF;
    IF TG_OP <> 'DELETE' THEN v_new := to_jsonb(NEW); END IF;
    IF LEAST((v_old->>TG_ARGV[0])::date, (v_new->>TG_ARGV[0])::date) <= v_until
       AND (public.finance_row_locks(v_old, TG_ARGV[1]) OR public.finance_row_locks(v_new, TG_ARGV[1]))
       AND (TG_OP <> 'UPDATE'
            OR public.finance_book_facts(v_old, TG_ARGV[1]) IS DISTINCT FROM public.finance_book_facts(v_new, TG_ARGV[1])) THEN
      PERFORM public.finance_raise_period_locked(TG_ARGV[2], v_until);
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

-- Line items: TG_ARGV[0] = document table, [1] = column that names the document, [2] = its date column,
-- [3] = its status column, [4] = which lock. SECURITY DEFINER only to read the document's date and status.
CREATE OR REPLACE FUNCTION public.finance_line_period_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_until date := public.finance_locked_until(TG_ARGV[4]);
  v_old jsonb;
  v_new jsonb;
  v_locked boolean;
BEGIN
  IF v_until IS NOT NULL THEN
    IF TG_OP <> 'INSERT' THEN v_old := to_jsonb(OLD); END IF;
    IF TG_OP <> 'DELETE' THEN v_new := to_jsonb(NEW); END IF;
    IF v_old IS DISTINCT FROM v_new THEN
      -- No document left: the lines go with a document that was allowed to go.
      EXECUTE format('SELECT EXISTS (SELECT 1 FROM public.%I d WHERE d.id IN ($1, $2) AND d.%I <= $3 AND public.finance_row_locks(to_jsonb(d), $4))',
        TG_ARGV[0], TG_ARGV[2])
        INTO v_locked USING (v_old->>TG_ARGV[1])::uuid, (v_new->>TG_ARGV[1])::uuid, v_until, TG_ARGV[3];
      IF v_locked THEN
        PERFORM public.finance_raise_period_locked(TG_ARGV[4], v_until);
      END IF;
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

-- TG_ARGV[0] = status column.
CREATE OR REPLACE FUNCTION public.finance_issued_delete_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_row jsonb := to_jsonb(OLD);
BEGIN
  IF v_row->>TG_ARGV[0] = 'cancelled' OR public.finance_document_booked(v_row->>TG_ARGV[0], v_row->'extra') THEN
    RAISE EXCEPTION 'An issued document cannot be deleted, because its number must stay in the GST return. Cancel it instead.';
  END IF;
  RETURN OLD;
END;
$$;

DO $$
DECLARE
  d record;
BEGIN
  FOR d IN SELECT * FROM (VALUES
    ('finance_tax_invoices', 'tax_date', 'tax_status', 'finance_tax_invoice_lines', 'tax_invoice_id', true, 'gst'),
    ('finance_credit_notes', 'credit_note_date', 'credit_note_status', 'finance_credit_note_lines', 'credit_note_id', true, 'gst'),
    ('finance_sales_debit_notes', 'sales_debit_note_date', 'sales_debit_note_status', 'finance_sales_debit_note_lines', 'sales_debit_note_id', true, 'gst'),
    ('finance_purchase_bills', 'purchase_date', 'purchase_status', 'finance_purchase_bill_lines', 'purchase_bill_id', false, 'gst'),
    ('finance_debit_notes', 'debit_note_date', 'debit_note_status', 'finance_debit_note_lines', 'debit_note_id', false, 'gst'),
    ('finance_expenses', 'expense_date', 'expense_status', NULL, NULL, false, 'money'),
    ('finance_journals', 'journal_date', '', 'finance_journal_lines', 'journal_id', false, 'money'),
    ('transactions', 'txn_date', '', NULL, NULL, false, 'money')
  ) AS v(tbl, date_col, status_col, lines, parent, issued, part)
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_period_guard ON public.%I', d.tbl);
    EXECUTE format('CREATE TRIGGER trg_period_guard BEFORE INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.finance_period_guard(%L, %L, %L)',
      d.tbl, d.date_col, d.status_col, d.part);
    IF d.lines IS NOT NULL THEN
      EXECUTE format('DROP TRIGGER IF EXISTS trg_period_guard ON public.%I', d.lines);
      EXECUTE format('CREATE TRIGGER trg_period_guard BEFORE INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.finance_line_period_guard(%L, %L, %L, %L, %L)',
        d.lines, d.tbl, d.parent, d.date_col, d.status_col, d.part);
    END IF;
    IF d.issued THEN
      EXECUTE format('DROP TRIGGER IF EXISTS trg_issued_delete_guard ON public.%I', d.tbl);
      EXECUTE format('CREATE TRIGGER trg_issued_delete_guard BEFORE DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.finance_issued_delete_guard(%L)',
        d.tbl, d.status_col);
    END IF;
  END LOOP;

  -- Change history for the line items (and the quotation, which had none).
  FOR d IN SELECT unnest(ARRAY['finance_tax_invoice_lines', 'finance_credit_note_lines', 'finance_sales_debit_note_lines',
                               'finance_proforma_invoice_lines', 'finance_purchase_bill_lines', 'finance_debit_note_lines',
                               'finance_purchase_order_lines', 'finance_journal_lines', 'quotations', 'quotation_line_items']) AS tbl
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS zz_audit_row_change ON public.%I', d.tbl);
    EXECUTE format('CREATE TRIGGER zz_audit_row_change AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.audit_row_change()', d.tbl);
  END LOOP;
END $$;

SELECT public.app_apply_customer_lockout();

NOTIFY pgrst, 'reload schema';
