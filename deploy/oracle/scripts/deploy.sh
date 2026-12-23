#!/usr/bin/env bash
# Deploy the latest main on the Oracle server: database backup, pull, build the web app and the containers, apply DB
# migrations, then switch the site and the containers over. The database is always ready before the code that needs it,
# and a build or migration that fails stops the release while the old version keeps running. Run on the server (GitHub Actions calls it over SSH after a merge to main):
#   bash /opt/qe/app/deploy/oracle/scripts/deploy.sh            # latest origin/main
#   bash /opt/qe/app/deploy/oracle/scripts/deploy.sh --no-pull  # the checkout as it is
set -euo pipefail

# The GitHub key may be limited to this script (forced command in authorized_keys). The "Deploy preview" workflow
# asks for preview-deploy.sh; hand that over before anything touches the live checkout.
case "${SSH_ORIGINAL_COMMAND:-}" in
  *preview-deploy.sh*) exec bash "$(dirname "$0")/preview-deploy.sh" ;;
esac

APP=/opt/qe/app
ORACLE="$APP/deploy/oracle"
cd "$APP"

set -a
# shellcheck disable=SC1091
. "$ORACLE/.env"
set +a
PREVIEW_DOMAIN=${PREVIEW_DOMAIN:-preview.$APP_DOMAIN}
export PREVIEW_DOMAIN
compose() { docker compose -f "$ORACLE/docker-compose.yml" --env-file "$ORACLE/.env" "$@"; }

# Every release starts with a database backup (docs/workflow.md): a failed backup stops the release.
echo "== Database backup before the release"
if compose ps --status running --services 2>/dev/null | grep -qx db; then
  mkdir -p "$BACKUP_DIR/db"
  STAMP=$(date +%Y-%m-%d_%H%M%S)
  compose exec -T db pg_dump -U supabase_admin -d postgres -Fc \
    -n public -n private -n auth -n storage -n vault > "$BACKUP_DIR/db/release-$STAMP.dump.part"
  mv "$BACKUP_DIR/db/release-$STAMP.dump.part" "$BACKUP_DIR/db/release-$STAMP.dump"
  echo "$BACKUP_DIR/db/release-$STAMP.dump ($(du -h "$BACKUP_DIR/db/release-$STAMP.dump" | cut -f1))"
  # Keep the 15 newest release backups (the nightly ones are kept by backup.sh).
  ls -1t "$BACKUP_DIR"/db/release-*.dump 2>/dev/null | tail -n +16 | xargs -r rm -f
  # Off the server too when the nightly remote is set (kept 30 days there by backup.sh). The dump above is what the
  # release depends on: a failed copy is only reported, and the next nightly backup copies it again.
  if [ -n "${BACKUP_RCLONE_REMOTE:-}" ] && command -v rclone >/dev/null; then
    if timeout 900 rclone copy "$BACKUP_DIR/db/release-$STAMP.dump" "${BACKUP_RCLONE_REMOTE%/}/db"; then
      echo "Copied off the server → ${BACKUP_RCLONE_REMOTE%/}/db"
    else
      echo "WARNING: the release backup was NOT copied off the server (it is on this server; tonight's backup retries)."
    fi
  fi
else
  echo "Skipped: the database container is not running."
fi

if [ "${1:-}" != "--no-pull" ]; then
  git fetch --quiet origin main
  git reset --quiet --hard origin/main
fi
echo "== Deploying $(git log -1 --format='%h %s')"

# Extra logins for this server's "ubuntu" user: every public key line of deploy/oracle/authorized-keys.txt that is not
# yet in ~/.ssh/authorized_keys is added (never removed here). The GitHub key can only run this script, so this is how
# a new machine of the owner gets its login.
if [ -f "$ORACLE/authorized-keys.txt" ]; then
  mkdir -p "$HOME/.ssh" && chmod 700 "$HOME/.ssh"
  touch "$HOME/.ssh/authorized_keys" && chmod 600 "$HOME/.ssh/authorized_keys"
  while IFS= read -r KEYLINE; do
    case "$KEYLINE" in
      ssh-ed25519\ *|ssh-rsa\ *|ecdsa-sha2-*)
        if ! grep -qxF "$KEYLINE" "$HOME/.ssh/authorized_keys"; then
          printf '%s\n' "$KEYLINE" >> "$HOME/.ssh/authorized_keys"
          echo "Login key added: ${KEYLINE##* }"
        fi ;;
    esac
  done < "$ORACLE/authorized-keys.txt"
fi
# Caddy mounts this folder for the preview site; create it as this user before Docker would (as root).
mkdir -p "$DATA_DIR/preview"
# Docker creates a missing bind-mount folder as root (it did on the first release with the preview mount):
# give it back to this user so the deploy can write into it.
[ -w "$DATA_DIR/preview" ] || sudo -n chown "$(id -u):$(id -g)" "$DATA_DIR/preview"

echo "== Web app build"
docker run --rm \
  -u "$(id -u):$(id -g)" -e HOME=/tmp \
  -v "$APP/frontend/web":/web -w /web \
  -e VITE_SUPABASE_URL="https://$API_DOMAIN" \
  -e VITE_SUPABASE_ANON_KEY="$ANON_KEY" \
  -e VITE_PDF_SERVICE_URL="https://$PDF_DOMAIN/pdf" \
  node:22.23-bookworm-slim sh -c "npm ci --no-audit --no-fund --loglevel=error && npx vite build --outDir /web/dist-oracle --emptyOutDir"

echo "== Container build"
# A broken Caddyfile must not take the site down: validate it first.
compose run --rm --no-deps -T caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null \
  || { echo "Caddyfile is invalid — deploy stopped, the running site is unchanged."; exit 1; }
compose build

echo "== Database migrations"
# Before the switch: migrations keep the running (old) code working (docs/workflow.md, rule 1), while new code may
# need the new tables at once.
compose up -d --wait db
if compose exec -T db psql -U supabase_admin -d postgres -tAc "select to_regclass('public.app_schema_migrations') is not null" | grep -q t; then
  # Only pg is needed to run migrations; --ignore-scripts keeps package install scripts off the server.
  (cd "$APP" && npm ci --ignore-scripts --no-audit --no-fund --loglevel=error >/dev/null)
  DATABASE_URL="postgres://supabase_admin:${POSTGRES_PASSWORD}@127.0.0.1:5432/postgres" node "$APP/backend/scripts/apply-migrations.mjs"
  # PostgREST keeps the schema in memory: make it read the new one even when a migration forgot to say so.
  compose exec -T db psql -U supabase_admin -d postgres -qc "NOTIFY pgrst, 'reload schema'"
else
  echo "Skipped: the database has not been restored from Railway yet (scripts/migrate-db.sh)."
fi

echo "== Switch to the new version"
# Swap the served folder in one step so visitors never see a half-copied build.
rm -rf "$DATA_DIR/web.next" && cp -a "$APP/frontend/web/dist-oracle" "$DATA_DIR/web.next"
rm -rf "$DATA_DIR/web.prev" && { [ -d "$DATA_DIR/web" ] && mv "$DATA_DIR/web" "$DATA_DIR/web.prev" || true; }
mv "$DATA_DIR/web.next" "$DATA_DIR/web"
compose up -d --remove-orphans
# Caddy keeps the bind-mounted web folder open; restart it so it serves the new one.
compose restart caddy >/dev/null

echo "== Health"
healthy=0
for _ in $(seq 1 12); do
  sleep 5
  if curl -fsS --max-time 10 "https://$API_DOMAIN/health" && curl -fsS --max-time 10 -o /dev/null "https://$APP_DOMAIN/"; then
    healthy=1; break
  fi
done
compose ps --format 'table {{.Service}}\t{{.State}}\t{{.Status}}'
if [ "$healthy" = 1 ]; then
  echo "Site and API answer."
else
  # The release is out, but it does not answer: the GitHub run must show red, not green.
  echo "The site or the API does not answer one minute after the release. Previous web build: $DATA_DIR/web.prev"
  exit 1
fi

docker image prune -f >/dev/null
echo "== Done"
