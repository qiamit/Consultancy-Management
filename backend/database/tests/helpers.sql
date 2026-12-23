-- Shared by the test files (\ir helpers.sql, after BEGIN).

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
