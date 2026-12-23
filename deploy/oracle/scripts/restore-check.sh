#!/usr/bin/env bash
# Proves that the newest database backup can really be restored: it restores the dump into a throw-away Postgres
# container (same image, no network, removed at the end) and compares the row counts with the live database.
# The live database is only read. backup.sh runs it every Sunday; by hand:
#   bash /opt/qe/app/deploy/oracle/scripts/restore-check.sh              # newest nightly / release dump
#   bash /opt/qe/app/deploy/oracle/scripts/restore-check.sh <file.dump>  # this dump
# The result goes to $BACKUP_DIR/restore-check.state ("ok" or "failed", time, details); health-alert.sh mails a failure.
set -euo pipefail

ORACLE=/opt/qe/app/deploy/oracle
set -a
# shellcheck disable=SC1091
. "$ORACLE/.env"
set +a
compose() { docker compose -f "$ORACLE/docker-compose.yml" --env-file "$ORACLE/.env" "$@"; }

STATE="$BACKUP_DIR/restore-check.state"
NAME=qe-restore-check
DUMP=${1:-$(ls -1t "$BACKUP_DIR"/db/qe-*.dump "$BACKUP_DIR"/db/release-*.dump 2>/dev/null | head -1 || true)}
LOG=$(mktemp)

finish() { # ok|failed, details
  printf '%s\n%s\n%s\n' "$1" "$(date +%s)" "$2" > "$STATE"
  echo "[$(date)] restore check $1: $2"
  [ "$1" = ok ] || { tail -5 "$LOG" >&2; exit 1; }
}
cleanup() { docker rm -f -v "$NAME" >/dev/null 2>&1 || true; rm -f "$LOG"; }
trap cleanup EXIT

[ -n "$DUMP" ] && [ -s "$DUMP" ] || finish failed "no database dump to check"
IMAGE=$(compose config --images db)
echo "[$(date)] restore check of $(basename "$DUMP") in a throw-away $IMAGE"

docker rm -f -v "$NAME" >/dev/null 2>&1 || true
docker run -d --name "$NAME" --network none --memory 1500m --cpus 1 --shm-size 256m \
  -e POSTGRES_HOST=/var/run/postgresql -e POSTGRES_DB=postgres -e PGDATABASE=postgres \
  -e POSTGRES_PASSWORD=restore-check -e PGPASSWORD=restore-check -e JWT_SECRET=restore-check -e JWT_EXP=3600 \
  -v "$ORACLE/db/roles.sql":/docker-entrypoint-initdb.d/init-scripts/99-roles.sql:ro \
  "$IMAGE" postgres -c config_file=/etc/postgresql/postgresql.conf >/dev/null

# During its first start the image listens on the socket only, so "localhost" answers when it is really ready.
ready=0
for _ in $(seq 1 90); do
  if docker exec "$NAME" pg_isready -q -U postgres -h localhost 2>/dev/null; then ready=1; break; fi
  sleep 2
done
[ "$ready" = 1 ] || finish failed "the check database did not start"

# The same command as the restore steps in README.md. Objects the image already has give harmless errors, so the
# row counts below decide, not the exit code.
docker exec -i "$NAME" pg_restore -U supabase_admin -d postgres --clean --if-exists < "$DUMP" > "$LOG" 2>&1 || true

COUNTS="select string_agg(t || '=' || n, ' ' order by t) from (
  select 'clients' t, count(*) n from public.clients
  union all select 'licences', count(*) from public.bis_projects
  union all select 'invoices', count(*) from public.finance_tax_invoices
  union all select 'invoice-lines', count(*) from public.finance_tax_invoice_lines
  union all select 'transactions', count(*) from public.transactions
  union all select 'audit-log', count(*) from public.audit_log
  union all select 'logins', count(*) from auth.users
  union all select 'files', count(*) from storage.objects
  union all select 'policies', count(*) from pg_policies where schemaname = 'public'
  union all select 'functions', count(*) from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public') c"
live=$(compose exec -T db psql -U supabase_admin -d postgres -Atc "$COUNTS")
restored=$(docker exec "$NAME" psql -U supabase_admin -d postgres -Atc "$COUNTS" 2>>"$LOG" || true)
[ -n "$restored" ] || finish failed "$(basename "$DUMP"): tables are missing after the restore"

# People may have worked since the dump: up to 2% + 20 rows may differ.
bad=""
for pair in $live; do
  key=${pair%%=*}; want=${pair#*=}
  got=$(tr ' ' '\n' <<<"$restored" | sed -n "s/^$key=//p")
  diff=$(( want > ${got:-0} ? want - ${got:-0} : ${got:-0} - want ))
  [ "$diff" -le $(( want / 50 + 20 )) ] && { [ "$want" = 0 ] || [ "${got:-0}" -gt 0 ]; } || bad="$bad $key (live $want, backup ${got:-0})"
done
[ -z "$bad" ] || finish failed "$(basename "$DUMP"): row counts differ:$bad"
finish ok "$(basename "$DUMP"): $restored"
