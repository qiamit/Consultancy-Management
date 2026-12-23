-- What the self-hosted stack (Supabase Postgres image, GoTrue, storage-api) has before the app's own migrations,
-- reduced to what the migrations and the tests use. Only for a throw-away test database, see run.sh.

CREATE ROLE postgres SUPERUSER;
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role BYPASSRLS;
CREATE ROLE authenticator;
CREATE ROLE supabase_auth_admin;
CREATE ROLE supabase_storage_admin;
CREATE ROLE dashboard_user;
GRANT anon, authenticated, service_role TO authenticator;

CREATE SCHEMA auth;
CREATE SCHEMA storage;
CREATE SCHEMA extensions;
CREATE SCHEMA vault;
CREATE SCHEMA private;
CREATE EXTENSION pgcrypto SCHEMA extensions;
CREATE EXTENSION "uuid-ossp" SCHEMA extensions;
CREATE EXTENSION pg_trgm SCHEMA extensions;
DO $$ BEGIN EXECUTE format('ALTER DATABASE %I SET search_path = public, extensions', current_database()); END $$;

-- GoTrue
CREATE TABLE auth.users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text, raw_user_meta_data jsonb, raw_app_meta_data jsonb,
  created_at timestamptz DEFAULT now(), updated_at timestamptz, last_sign_in_at timestamptz, banned_until timestamptz,
  encrypted_password text, aud text, role text, email_confirmed_at timestamptz, instance_id uuid,
  confirmation_token text, recovery_token text, email_change text, email_change_token_new text, phone text,
  phone_confirmed_at timestamptz, confirmed_at timestamptz, confirmation_sent_at timestamptz, recovery_sent_at timestamptz,
  is_super_admin boolean, is_sso_user boolean, deleted_at timestamptz, invited_at timestamptz,
  email_change_token_current text, email_change_confirm_status integer, reauthentication_token text, phone_change text,
  phone_change_token text, is_anonymous boolean
);
CREATE TABLE auth.identities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), provider_id text, user_id uuid REFERENCES auth.users ON DELETE CASCADE,
  identity_data jsonb, provider text, email text, created_at timestamptz, updated_at timestamptz, last_sign_in_at timestamptz
);
CREATE TABLE auth.sessions (id uuid PRIMARY KEY, user_id uuid REFERENCES auth.users ON DELETE CASCADE, aal text);
CREATE TABLE auth.refresh_tokens (id bigserial, user_id text, session_id uuid, token text, revoked bool);
CREATE TABLE auth.mfa_factors (id uuid PRIMARY KEY, user_id uuid, status text, factor_type text);
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT COALESCE(NULLIF(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT (auth.jwt()->>'sub')::uuid $$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT auth.jwt()->>'role' $$;
CREATE FUNCTION auth.email() RETURNS text LANGUAGE sql STABLE AS $$ SELECT auth.jwt()->>'email' $$;

-- storage-api
CREATE TABLE storage.buckets (
  id text PRIMARY KEY, name text, public bool DEFAULT false, file_size_limit bigint, allowed_mime_types text[],
  owner uuid, created_at timestamptz DEFAULT now(), updated_at timestamptz
);
CREATE TABLE storage.objects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text, name text, owner uuid, owner_id text, metadata jsonb,
  created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(), path_tokens text[]
);
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
CREATE FUNCTION storage.foldername(name text) RETURNS text[] LANGUAGE sql IMMUTABLE AS $$
  SELECT (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;
CREATE FUNCTION storage.filename(name text) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT split_part(name, '/', -1) $$;
CREATE FUNCTION storage.extension(name text) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT split_part(name, '.', -1) $$;

-- vault: in the test database the secrets are plain text, there are none.
CREATE TABLE vault.secrets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text UNIQUE, secret text, description text DEFAULT '',
  created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now()
);
CREATE VIEW vault.decrypted_secrets AS SELECT *, secret AS decrypted_secret FROM vault.secrets;
CREATE FUNCTION vault.create_secret(a text, b text DEFAULT NULL, c text DEFAULT '', d uuid DEFAULT NULL) RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO vault.secrets (secret, name, description) VALUES (a, b, c) RETURNING id $$;
CREATE FUNCTION vault.update_secret(i uuid, a text DEFAULT NULL, b text DEFAULT NULL, c text DEFAULT NULL, d uuid DEFAULT NULL)
RETURNS void LANGUAGE sql AS $$ UPDATE vault.secrets SET secret = COALESCE(a, secret) WHERE id = i $$;

GRANT USAGE ON SCHEMA public, auth, storage, extensions TO anon, authenticated, service_role;
GRANT ALL ON storage.buckets, storage.objects TO authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
