-- Finance numbering and saving (audit of 23 Dec 2026).
--
-- 1. The series skips a number that a document already holds (imported or typed by hand). Until now it
--    handed out the next number blindly, so the save failed with "number already exists".
-- 2. A series whose prefix names a financial year ("QE/26-27/SL-") starts the new year by itself: the first
--    number taken on or after 1 April gets the new label and starts at 1. A document dated in an earlier year
--    gets that year's label and leaves the running series alone.
-- 3. A document and its lines are saved in one step (save_finance_document), together with its number, so a
--    broken connection can never leave a document without lines, or a number without a document.
--
-- Additive: next_document_number(p_doc_type) still works for the app version that is live while this runs.

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- Start year of the Indian financial year a date falls in (2026-04-01 .. 2027-03-31 = 2026).
CREATE OR REPLACE FUNCTION public.finance_year_start(p_date date)
RETURNS integer
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT EXTRACT(year FROM p_date)::integer - CASE WHEN EXTRACT(month FROM p_date) < 4 THEN 1 ELSE 0 END;
$$;

-- The financial year named in a prefix ("26-27" or "2026-27" = 2026); null when it names none.
CREATE OR REPLACE FUNCTION public.document_prefix_year(p_prefix text)
RETURNS integer
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  m text[] := regexp_match(COALESCE(p_prefix, ''), '(?<!\d)(?:20)?(\d{2})-(\d{2})(?!\d)');
BEGIN
  IF m IS NULL OR (m[1]::integer + 1) % 100 <> m[2]::integer THEN
    RETURN NULL;
  END IF;
  RETURN 2000 + m[1]::integer;
END;
$$;

-- The same prefix with another financial year in it. A prefix without a year comes back unchanged.
CREATE OR REPLACE FUNCTION public.document_prefix_for_year(p_prefix text, p_year integer)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT CASE WHEN public.document_prefix_year(p_prefix) IS NULL THEN p_prefix
    ELSE regexp_replace(p_prefix, '(?<!\d)(20)?\d{2}-\d{2}(?!\d)',
      '\1' || lpad((p_year % 100)::text, 2, '0') || '-' || lpad(((p_year + 1) % 100)::text, 2, '0'))
  END;
$$;

-- Where each series keeps its numbers. One place, used by every function below.
CREATE OR REPLACE FUNCTION public.document_series_source(p_doc_type text)
RETURNS TABLE (module_path text, table_name text, number_column text, row_filter text)
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT v.module_path, v.table_name, v.number_column, v.row_filter
  FROM (VALUES
    ('QUOTATION', '/finance/sale/quotation', 'quotations', 'quotation_number', 'true'),
    ('PROFORMA', '/finance/sale/proforma-invoice', 'finance_proforma_invoices', 'proforma_invoice_number', 'true'),
    ('TAX_INVOICE', '/finance/sale/invoice', 'finance_tax_invoices', 'tax_invoice_number', 'true'),
    ('CREDIT_NOTE', '/finance/sale/credit-note', 'finance_credit_notes', 'credit_note_number', 'true'),
    ('PAYMENT_RECEIPT', '/finance/sale/payment-receipt', 'transactions', 'receipt_number', 'payment_flow = ''in'''),
    ('PURCHASE', '/finance/purchase/bill', 'finance_purchase_bills', 'purchase_bill_number', 'true'),
    ('PAYMENT_MADE', '/finance/purchase/payment', 'transactions', 'receipt_number',
      'payment_flow = ''out'' AND extra->>''book'' = ''payment_made'''),
    ('DEBIT_NOTE', '/finance/purchase/debit-note', 'finance_debit_notes', 'debit_note_number', 'true'),
    ('PURCHASE_ORDER', '/finance/purchase/order', 'finance_purchase_orders', 'purchase_order_number', 'true'),
    ('EXPENSE', '/finance/expense', 'finance_expenses', 'expense_number', 'true'),
    ('REFUND', '/finance/sale/refund', 'transactions', 'receipt_number',
      'payment_flow = ''out'' AND extra->>''book'' = ''refund'''),
    ('SALES_DEBIT_NOTE', '/finance/sale/debit-note', 'finance_sales_debit_notes', 'sales_debit_note_number', 'true'),
    ('JOURNAL', '/finance/journal', 'finance_journals', 'journal_number', 'true')
  ) AS v(doc_type, module_path, table_name, number_column, row_filter)
  WHERE v.doc_type = upper(btrim(COALESCE(p_doc_type, '')));
$$;

-- Internal: the number a document of this date gets, and where the series stands after it is taken.
-- It checks no rights, so it is not callable from outside; the functions below check them.
CREATE OR REPLACE FUNCTION public.document_series_candidate(p_doc_type text, p_date date)
RETURNS TABLE (doc_number text, series_prefix text, series_next integer, moves_series boolean)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_type text := upper(btrim(COALESCE(p_doc_type, '')));
  v_today date := (now() AT TIME ZONE 'Asia/Kolkata')::date;
  v_doc_year integer := public.finance_year_start(COALESCE(p_date, v_today));
  v_this_year integer := public.finance_year_start(v_today);
  v_src record;
  v_series record;
  v_prefix_year integer;
  v_prefix text;
  v_next integer;
  v_used boolean;
BEGIN
  SELECT * INTO v_src FROM public.document_series_source(v_type);
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unknown document series %', p_doc_type;
  END IF;
  SELECT prefix, next_number, pad_width INTO v_series FROM public.document_series WHERE doc_type = v_type;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Document series is not configured';
  END IF;

  v_prefix := v_series.prefix;
  v_next := GREATEST(1, v_series.next_number);
  moves_series := true;
  v_prefix_year := public.document_prefix_year(v_prefix);
  IF v_prefix_year IS NOT NULL AND v_prefix_year <> v_doc_year THEN
    v_prefix := public.document_prefix_for_year(v_prefix, v_doc_year);
    IF v_doc_year > v_prefix_year AND v_doc_year <= v_this_year THEN
      -- The new financial year has begun: the series moves on to it.
      v_next := 1;
    ELSE
      -- A document of a closed year, or one dated ahead: it follows the highest number of its own year.
      moves_series := false;
      EXECUTE format(
        'SELECT COALESCE(MAX(substr(btrim(%1$I), %2$s)::integer), 0) + 1 FROM public.%3$I
          WHERE %4$s AND starts_with(btrim(%1$I), $1) AND substr(btrim(%1$I), %2$s) ~ ''^\d{1,8}$''',
        v_src.number_column, length(v_prefix) + 1, v_src.table_name, v_src.row_filter)
        INTO v_next USING v_prefix;
    END IF;
  END IF;

  LOOP
    EXECUTE format(
      'SELECT EXISTS (SELECT 1 FROM public.%I WHERE %s AND lower(btrim(%I)) IN ($1, $2))',
      v_src.table_name, v_src.row_filter, v_src.number_column)
      INTO v_used
      USING lower(v_prefix || lpad(v_next::text, GREATEST(v_series.pad_width, length(v_next::text)), '0')),
            lower(v_prefix || v_next::text);
    EXIT WHEN NOT v_used;
    v_next := v_next + 1;
  END LOOP;

  doc_number := v_prefix || lpad(v_next::text, GREATEST(v_series.pad_width, length(v_next::text)), '0');
  series_prefix := v_prefix;
  series_next := v_next + 1;
  RETURN NEXT;
END;
$$;

-- p_date is new and optional, so the one-argument call of the live app keeps working.
DROP FUNCTION IF EXISTS public.next_document_number(text);
CREATE FUNCTION public.next_document_number(p_doc_type text, p_date date DEFAULT NULL)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_type text := upper(btrim(COALESCE(p_doc_type, '')));
  v_path text;
  v_got record;
BEGIN
  SELECT s.module_path INTO v_path FROM public.document_series_source(v_type) s;
  IF v_path IS NULL OR NOT public.app_can_edit(v_path) THEN
    RAISE EXCEPTION 'No edit access for this document series';
  END IF;
  -- One at a time per series, so two people never get the same number.
  PERFORM 1 FROM public.document_series WHERE doc_type = v_type FOR UPDATE;
  SELECT * INTO v_got FROM public.document_series_candidate(v_type, p_date);
  IF v_got.moves_series THEN
    UPDATE public.document_series
       SET prefix = v_got.series_prefix, next_number = v_got.series_next
     WHERE doc_type = v_type;
  END IF;
  RETURN v_got.doc_number;
END;
$$;

-- The number the next save would get, without taking it.
CREATE OR REPLACE FUNCTION public.peek_document_number(p_doc_type text, p_date date DEFAULT NULL)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_path text;
BEGIN
  SELECT s.module_path INTO v_path FROM public.document_series_source(p_doc_type) s;
  IF v_path IS NULL OR NOT public.app_can_edit(v_path) THEN
    RETURN NULL;
  END IF;
  RETURN (SELECT c.doc_number FROM public.document_series_candidate(p_doc_type, p_date) c);
END;
$$;

-- Gives back the last number taken when no document holds it any more. True when it went back.
CREATE OR REPLACE FUNCTION public.release_document_number(p_doc_type text, p_number text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_type text := upper(btrim(COALESCE(p_doc_type, '')));
  v_src record;
  v_series record;
  v_used boolean;
BEGIN
  SELECT * INTO v_src FROM public.document_series_source(v_type);
  IF NOT FOUND OR NOT public.app_can_edit(v_src.module_path) THEN
    RAISE EXCEPTION 'No edit access for this document series';
  END IF;
  SELECT prefix, next_number, pad_width INTO v_series
    FROM public.document_series WHERE doc_type = v_type FOR UPDATE;
  IF NOT FOUND OR v_series.next_number <= 1
     OR btrim(COALESCE(p_number, '')) <> v_series.prefix
        || lpad((v_series.next_number - 1)::text, GREATEST(v_series.pad_width, length((v_series.next_number - 1)::text)), '0') THEN
    RETURN false;
  END IF;
  EXECUTE format('SELECT EXISTS (SELECT 1 FROM public.%I WHERE %s AND lower(btrim(%I)) = lower($1))',
    v_src.table_name, v_src.row_filter, v_src.number_column)
    INTO v_used USING btrim(p_number);
  IF v_used THEN
    RETURN false;
  END IF;
  UPDATE public.document_series SET next_number = next_number - 1 WHERE doc_type = v_type;
  RETURN true;
END;
$$;

-- Saves one document with its lines in one step. Runs with the caller's own rights: Module Access decides,
-- exactly as for a direct save. With p_take_number the number comes from the series in the same step, so a
-- save that fails gives it back by itself.
CREATE OR REPLACE FUNCTION public.save_finance_document(
  p_doc_type text,
  p_id uuid,
  p_header jsonb,
  p_lines jsonb,
  p_take_number boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_type text := upper(btrim(COALESCE(p_doc_type, '')));
  v_table text;
  v_lines_table text;
  v_parent text;
  v_number_col text;
  v_date_col text;
  v_order_col text;
  v_header jsonb := COALESCE(p_header, '{}'::jsonb) - 'id' - 'created_at';
  v_id uuid := COALESCE(p_id, gen_random_uuid());
  v_cols text;
  v_line_cols text;
  v_unknown text;
  v_lines jsonb;
  v_same boolean := false;
  v_count integer;
BEGIN
  SELECT s.table_name, s.number_column INTO v_table, v_number_col FROM public.document_series_source(v_type) s;
  SELECT m.lines_table, m.parent, m.date_col, m.order_col INTO v_lines_table, v_parent, v_date_col, v_order_col
  FROM (VALUES
    ('QUOTATION', 'quotation_line_items', 'quotation_id', 'quotation_date', 'line_no'),
    ('PROFORMA', 'finance_proforma_invoice_lines', 'proforma_invoice_id', 'proforma_date', 'sort_order'),
    ('TAX_INVOICE', 'finance_tax_invoice_lines', 'tax_invoice_id', 'tax_date', 'sort_order'),
    ('CREDIT_NOTE', 'finance_credit_note_lines', 'credit_note_id', 'credit_note_date', 'sort_order'),
    ('SALES_DEBIT_NOTE', 'finance_sales_debit_note_lines', 'sales_debit_note_id', 'sales_debit_note_date', 'sort_order'),
    ('PURCHASE', 'finance_purchase_bill_lines', 'purchase_bill_id', 'purchase_date', 'sort_order'),
    ('DEBIT_NOTE', 'finance_debit_note_lines', 'debit_note_id', 'debit_note_date', 'sort_order'),
    ('PURCHASE_ORDER', 'finance_purchase_order_lines', 'purchase_order_id', 'purchase_order_date', 'sort_order')
  ) AS m(doc_type, lines_table, parent, date_col, order_col)
  WHERE m.doc_type = v_type;
  IF v_table IS NULL OR v_lines_table IS NULL THEN
    RAISE EXCEPTION 'This document type cannot be saved here';
  END IF;
  IF jsonb_typeof(p_lines) IS DISTINCT FROM 'array' OR jsonb_array_length(p_lines) = 0 THEN
    RAISE EXCEPTION 'Add at least one line item.';
  END IF;

  IF p_take_number AND p_id IS NULL THEN
    v_header := v_header || jsonb_build_object(v_number_col,
      public.next_document_number(v_type, NULLIF(v_header->>v_date_col, '')::date));
  END IF;
  IF btrim(COALESCE(v_header->>v_number_col, '')) = '' THEN
    RAISE EXCEPTION 'Document number is required.';
  END IF;

  -- Only real columns; a name the table does not have is a mistake, never silently dropped.
  SELECT string_agg(quote_ident(k.key), ', ' ORDER BY k.key) FILTER (WHERE c.column_name IS NOT NULL),
         string_agg(k.key, ', ') FILTER (WHERE c.column_name IS NULL)
    INTO v_cols, v_unknown
    FROM jsonb_object_keys(v_header) AS k(key)
    LEFT JOIN information_schema.columns c
      ON c.table_schema = 'public' AND c.table_name = v_table AND c.column_name = k.key;
  IF v_unknown IS NOT NULL THEN
    RAISE EXCEPTION 'Unknown field(s) for %: %', v_table, v_unknown;
  END IF;

  IF p_id IS NULL THEN
    EXECUTE format('INSERT INTO public.%1$I (id, %2$s) SELECT $2, %2$s FROM jsonb_populate_record(NULL::public.%1$I, $1)', v_table, v_cols)
      USING v_header, v_id;
  ELSE
    EXECUTE format('UPDATE public.%1$I SET (%2$s) = (SELECT %2$s FROM jsonb_populate_record(NULL::public.%1$I, $1)) WHERE id = $2', v_table, v_cols)
      USING v_header, v_id;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    IF v_count <> 1 THEN
      RAISE EXCEPTION 'This document could not be saved. It may have been deleted, or you may not edit it.';
    END IF;
  END IF;

  -- Lines: every row carries the same fields; the parent and a fresh id are set here.
  SELECT jsonb_agg((l.line - 'id' - 'created_at') || jsonb_build_object(v_parent, v_id) ORDER BY l.ord)
    INTO v_lines FROM jsonb_array_elements(p_lines) WITH ORDINALITY AS l(line, ord);
  SELECT string_agg(quote_ident(k.key), ', ' ORDER BY k.key) FILTER (WHERE c.column_name IS NOT NULL),
         string_agg(k.key, ', ') FILTER (WHERE c.column_name IS NULL)
    INTO v_line_cols, v_unknown
    FROM (SELECT DISTINCT jsonb_object_keys(e) AS key FROM jsonb_array_elements(v_lines) e) k
    LEFT JOIN information_schema.columns c
      ON c.table_schema = 'public' AND c.table_name = v_lines_table AND c.column_name = k.key;
  IF v_unknown IS NOT NULL THEN
    RAISE EXCEPTION 'Unknown field(s) for %: %', v_lines_table, v_unknown;
  END IF;

  IF p_id IS NOT NULL THEN
    -- Lines nobody changed are left alone, so the change history shows only real changes.
    EXECUTE format(
      'SELECT (SELECT jsonb_agg(to_jsonb(o) ORDER BY o.%4$I) FROM (SELECT %2$s FROM public.%1$I WHERE %3$I = $1) o)
         IS NOT DISTINCT FROM
              (SELECT jsonb_agg(to_jsonb(n) ORDER BY n.%4$I) FROM (SELECT %2$s FROM jsonb_populate_recordset(NULL::public.%1$I, $2)) n)',
      v_lines_table, v_line_cols, v_parent, v_order_col)
      INTO v_same USING v_id, v_lines;
    IF NOT v_same THEN
      EXECUTE format('DELETE FROM public.%I WHERE %I = $1', v_lines_table, v_parent) USING v_id;
    END IF;
  END IF;
  IF NOT v_same THEN
    EXECUTE format('INSERT INTO public.%1$I (%2$s) SELECT %2$s FROM jsonb_populate_recordset(NULL::public.%1$I, $1)', v_lines_table, v_line_cols)
      USING v_lines;
  END IF;

  RETURN jsonb_build_object('id', v_id, 'number', v_header->>v_number_col);
END;
$$;

REVOKE ALL ON FUNCTION public.document_series_candidate(text, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.next_document_number(text, date) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.peek_document_number(text, date) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.release_document_number(text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.save_finance_document(text, uuid, jsonb, jsonb, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.next_document_number(text, date) TO authenticated;
GRANT EXECUTE ON FUNCTION public.peek_document_number(text, date) TO authenticated;
GRANT EXECUTE ON FUNCTION public.release_document_number(text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.save_finance_document(text, uuid, jsonb, jsonb, boolean) TO authenticated;

NOTIFY pgrst, 'reload schema';
