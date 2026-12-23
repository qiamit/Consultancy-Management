#!/usr/bin/env bash
# Database tests on an EMPTY, throw-away Postgres (never the live server): builds the schema from every migration, then
# runs the test files that need no real records. Used by .github/workflows/database-checks.yml.
#   DATABASE_URL=postgres://supabase_admin:...@localhost:5432/postgres backend/database/tests/run.sh
set -euo pipefail
cd "$(dirname "$0")/../../.."
: "${DATABASE_URL:?set DATABASE_URL to a throw-away database}"

if [ "$(psql "$DATABASE_URL" -Atc "SELECT to_regclass('public.clients') IS NULL")" != "t" ]; then
  echo "This database already has the app's tables. The tests only run on an empty one." >&2
  exit 1
fi

psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -q -f backend/database/tests/empty-server.sql
# The tables the old app made, from before the migrations.
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -q -f backend/local-dev/db/legacy_schema.sql -f backend/local-dev/db/legacy_functions.sql >/dev/null
node backend/scripts/apply-migrations.mjs | grep -vE '^(OK|APPLY|MARK SKIPPED) '
for test in finance bis; do
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -q -At -f "backend/database/tests/$test.sql"
done
