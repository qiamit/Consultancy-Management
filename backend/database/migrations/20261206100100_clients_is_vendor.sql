-- Client Master: a party can be marked as a vendor whatever its Company Type.
--
-- Until now a purchase order, purchase bill, debit note or payment made was accepted only for a party whose
-- Company Type is Vendor or Both, so a Private Limited or Proprietorship supplier could not be used.
-- clients.is_vendor is the new flag (false for every existing row). A party is a vendor when the flag is
-- set OR its Company Type is Vendor or Both, so parties already typed that way keep working unchanged.
-- purchase_bill_vendor_check (purchase orders, purchase bills, debit notes; 20261009200000_f11_purchase_bills.sql)
-- and payment_made_vendor_check (20261009210000_f12_payments_made_debit_notes.sql) use that rule.
-- Adds one column with a default. Changes no existing value. Safe to run again.

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

ALTER TABLE public.clients ADD COLUMN IF NOT EXISTS is_vendor boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION public.purchase_bill_vendor_check()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_ok boolean;
BEGIN
  IF NEW.client_id IS NULL THEN
    RAISE EXCEPTION 'A purchase bill needs a vendor';
  END IF;
  SELECT (COALESCE(c.is_vendor, false) OR c.company_type IN ('Vendor', 'Both')) INTO v_ok
    FROM public.clients c
   WHERE c.id = NEW.client_id;
  IF v_ok IS NOT TRUE THEN
    RAISE EXCEPTION 'This party is not marked as a vendor in Client Master';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.payment_made_vendor_check()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_ok boolean;
BEGIN
  IF COALESCE(NEW.extra->>'book', '') IS DISTINCT FROM 'payment_made' THEN
    RETURN NEW;
  END IF;
  IF NEW.client_id IS NULL THEN
    RAISE EXCEPTION 'A payment made needs a vendor';
  END IF;
  SELECT (COALESCE(c.is_vendor, false) OR c.company_type IN ('Vendor', 'Both')) INTO v_ok
    FROM public.clients c
   WHERE c.id = NEW.client_id;
  IF v_ok IS NOT TRUE THEN
    RAISE EXCEPTION 'This party is not marked as a vendor in Client Master';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.purchase_bill_vendor_check() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.payment_made_vendor_check() FROM PUBLIC, anon;

NOTIFY pgrst, 'reload schema';
