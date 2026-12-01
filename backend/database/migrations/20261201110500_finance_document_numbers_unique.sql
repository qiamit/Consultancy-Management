-- Finance: a document number must not repeat (GST Rule 46: invoice numbers are unique and consecutive
-- within a financial year).
--
-- Adds a unique index on the normalised number (trimmed, case-insensitive) of tax invoices, credit
-- notes, proforma invoices and sales debit notes. The numbers carry the financial year in their prefix
-- (QE/26-27/SL/0018), so uniqueness over the whole table is uniqueness within the year as well, and it
-- also stops the same number being typed twice across years. Blank numbers are left out of the index.
-- Cancelled and draft documents keep their number, so they are inside the index too.
-- Payment receipts, quotations, purchase bills, purchase orders, purchase debit notes, expenses and
-- journals already have their own unique index and are not touched.
--
-- The live tables may already hold duplicates. This migration must not stop a deploy, so the work is
-- in public.finance_ensure_document_number_indexes(): for each table it looks for duplicates first,
-- creates the index only when there are none, and otherwise raises a WARNING that lists the repeated
-- numbers and moves on. Any other failure (for example a lock that cannot be taken in 5 seconds) is
-- also reported as a WARNING. After the duplicates are renumbered by hand, run
--   SELECT * FROM public.finance_ensure_document_number_indexes();
-- again as the database owner to add the missing indexes. Changes no data. Safe to run again.

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

CREATE OR REPLACE FUNCTION public.finance_ensure_document_number_indexes()
RETURNS TABLE (table_name text, index_name text, status text, detail text)
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  r record;
  v_groups integer;
  v_list text;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('finance_tax_invoices', 'tax_invoice_number', 'finance_tax_invoices_number_norm_uidx'),
      ('finance_credit_notes', 'credit_note_number', 'finance_credit_notes_number_norm_uidx'),
      ('finance_proforma_invoices', 'proforma_invoice_number', 'finance_proforma_invoices_number_norm_uidx'),
      ('finance_sales_debit_notes', 'sales_debit_note_number', 'finance_sales_debit_notes_number_norm_uidx')
    ) AS v(tbl, col, idx)
  LOOP
    table_name := r.tbl;
    index_name := r.idx;
    BEGIN
      IF to_regclass('public.' || quote_ident(r.tbl)) IS NULL THEN
        status := 'skipped';
        detail := 'table not found';
      ELSIF to_regclass('public.' || quote_ident(r.idx)) IS NOT NULL THEN
        status := 'exists';
        detail := '';
      ELSE
        EXECUTE format(
          'SELECT count(*)::integer, string_agg(d.num || '' (x'' || d.n || '')'', '', '' ORDER BY d.num)
             FROM (SELECT lower(btrim(%1$I)) AS num, count(*) AS n
                     FROM public.%2$I
                    WHERE btrim(COALESCE(%1$I, '''')) <> ''''
                    GROUP BY 1
                   HAVING count(*) > 1
                    ORDER BY 1
                    LIMIT 100) d',
          r.col, r.tbl)
          INTO v_groups, v_list;
        IF COALESCE(v_groups, 0) > 0 THEN
          status := 'duplicates';
          detail := v_list;
          RAISE WARNING 'finance document numbers: % has repeated numbers, unique index % NOT created. Repeated: %',
            r.tbl, r.idx, v_list;
        ELSE
          EXECUTE format(
            'CREATE UNIQUE INDEX IF NOT EXISTS %1$I ON public.%2$I (lower(btrim(%3$I))) WHERE btrim(%3$I) <> ''''',
            r.idx, r.tbl, r.col);
          status := 'created';
          detail := '';
        END IF;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      status := 'error';
      detail := SQLERRM;
      RAISE WARNING 'finance document numbers: unique index % on % NOT created: %', r.idx, r.tbl, SQLERRM;
    END;
    RETURN NEXT;
  END LOOP;
END;
$$;

-- Owner / migration use only: it creates indexes.
REVOKE ALL ON FUNCTION public.finance_ensure_document_number_indexes() FROM PUBLIC, anon, authenticated;

DO $$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT * FROM public.finance_ensure_document_number_indexes() LOOP
    RAISE NOTICE 'finance document numbers: % -> % %', r.table_name, r.status, r.detail;
  END LOOP;
END $$;

NOTIFY pgrst, 'reload schema';
