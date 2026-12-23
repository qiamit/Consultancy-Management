#!/usr/bin/env bash
# Hourly health check on the Oracle server (cron, installed by server-bootstrap.sh). It emails ALERT_EMAIL (from
# deploy/oracle/.env; default ACME_EMAIL) through Resend when something is wrong, and stays quiet otherwise:
#   - disk use of DATA_DIR or BACKUP_DIR above ALERT_DISK_PCT (default 80 %);
#   - the newest nightly / release database dump is older than ALERT_BACKUP_MAX_HOURS (default 36);
#   - the off-site copy (BACKUP_RCLONE_REMOTE set) has not finished in the last ALERT_BACKUP_MAX_HOURS;
#   - the weekly restore check of the backup (restore-check.sh) failed, or has not run for 9 days;
#   - a compose service is not running;
#   - https://$API_DOMAIN/health or https://$APP_DOMAIN does not answer.
# The same problem is reported once, then again every ALERT_REPEAT_HOURS (default 24) while it lasts, and a
# "recovered" mail goes out when everything is fine again. State lives in $BACKUP_DIR/health-alert.state.
# Uptime from outside the server (the server itself down) is not covered: use UptimeRobot (README).
#   bash /opt/qe/app/deploy/oracle/scripts/health-alert.sh            # check, mail on problems
#   bash /opt/qe/app/deploy/oracle/scripts/health-alert.sh --print    # only print the findings, never mail
set -uo pipefail

ORACLE=/opt/qe/app/deploy/oracle
set -a
# shellcheck disable=SC1091
. "$ORACLE/.env"
set +a
compose() { docker compose -f "$ORACLE/docker-compose.yml" --env-file "$ORACLE/.env" "$@"; }

ALERT_EMAIL=${ALERT_EMAIL:-${ACME_EMAIL:-}}
ALERT_DISK_PCT=${ALERT_DISK_PCT:-80}
ALERT_BACKUP_MAX_HOURS=${ALERT_BACKUP_MAX_HOURS:-36}
ALERT_REPEAT_HOURS=${ALERT_REPEAT_HOURS:-24}
STATE="$BACKUP_DIR/health-alert.state"
PRINT_ONLY=${1:-}

problems=()
note() { problems+=("$1"); }

# 1) Disk
for d in "$DATA_DIR" "$BACKUP_DIR"; do
  [ -d "$d" ] || continue
  pct=$(df -P "$d" | awk 'NR==2 {gsub("%","",$5); print $5}')
  if [ "${pct:-0}" -ge "$ALERT_DISK_PCT" ]; then
    note "Disk ${pct}% full at $d (limit ${ALERT_DISK_PCT}%)"
  fi
done

# 2) Newest database dump (nightly qe-*.dump or release-*.dump)
newest=$(ls -1t "$BACKUP_DIR"/db/qe-*.dump "$BACKUP_DIR"/db/release-*.dump 2>/dev/null | head -1)
if [ -z "$newest" ]; then
  note "No database dump found in $BACKUP_DIR/db"
else
  age_h=$(( ( $(date +%s) - $(stat -c %Y "$newest") ) / 3600 ))
  if [ "$age_h" -ge "$ALERT_BACKUP_MAX_HOURS" ]; then
    note "Newest database dump is ${age_h} h old: $(basename "$newest") (limit ${ALERT_BACKUP_MAX_HOURS} h)"
  fi
  if [ ! -s "$newest" ]; then
    note "Newest database dump is empty: $(basename "$newest")"
  fi
fi

# 3) Off-site copy: backup.sh prints "backup done" at the end of a successful run
if [ -n "${BACKUP_RCLONE_REMOTE:-}" ]; then
  log="$BACKUP_DIR/backup.log"
  last_done=$(grep -E '^\[.*\] backup done' "$log" 2>/dev/null | tail -1 | sed -E 's/^\[(.*)\] backup done.*/\1/')
  if [ -z "$last_done" ]; then
    note "backup.log has no completed run yet (off-site copy unverified)"
  else
    done_s=$(date -d "$last_done" +%s 2>/dev/null || echo 0)
    done_h=$(( ( $(date +%s) - done_s ) / 3600 ))
    if [ "$done_s" = 0 ] || [ "$done_h" -ge "$ALERT_BACKUP_MAX_HOURS" ]; then
      note "Last completed backup run (incl. off-site copy) was ${done_h} h ago"
    fi
  fi
fi

# 3b) Weekly restore check of the backup. No state file yet: it has not had its first Sunday.
if [ -f "$BACKUP_DIR/restore-check.state" ]; then
  { read -r rc_result; read -r rc_at; read -r rc_details; } < "$BACKUP_DIR/restore-check.state" || true
  if [ "${rc_result:-}" != ok ]; then
    note "The database backup could not be restored in the weekly check: ${rc_details:-no details}"
  elif [ $(( ( $(date +%s) - ${rc_at:-0} ) / 86400 )) -ge 9 ]; then
    note "The weekly restore check of the backup last ran $(( ( $(date +%s) - ${rc_at:-0} ) / 86400 )) days ago"
  fi
fi

# 4) Containers
expected="db auth rest storage functions mcp pdf caddy"
running=$(compose ps --status running --services 2>/dev/null || true)
for s in $expected; do
  grep -qx "$s" <<<"$running" || note "Container not running: $s"
done

# 5) HTTP from the server itself
curl -fsS --max-time 10 "https://${API_DOMAIN}/health" >/dev/null 2>&1 || note "API health failed: https://${API_DOMAIN}/health"
curl -fsS --max-time 10 -o /dev/null "https://${APP_DOMAIN}/" 2>/dev/null || note "Web site failed: https://${APP_DOMAIN}/"

# ── Report ───────────────────────────────────────────────────────────────────────────────────────
now=$(date +%s)
host=$(hostname)
if [ "${#problems[@]}" -eq 0 ]; then
  body="All checks passed on $host at $(date)."
  current_key="ok"
else
  body=$(printf '%s\n' "Health check on $host at $(date):" "" "${problems[@]/#/- }")
  current_key=$(printf '%s\n' "${problems[@]}" | sha256sum | cut -c1-16)
fi
echo "$body"
[ "$PRINT_ONLY" = "--print" ] && exit 0

prev_key=""; prev_at=0
[ -f "$STATE" ] && { read -r prev_key prev_at < "$STATE" || true; }

send=0; subject=""
if [ "$current_key" = "ok" ]; then
  if [ -n "$prev_key" ] && [ "$prev_key" != "ok" ]; then
    send=1; subject="[QE server] Recovered: all checks pass"
  fi
elif [ "$current_key" != "$prev_key" ] || [ $(( (now - ${prev_at:-0}) / 3600 )) -ge "$ALERT_REPEAT_HOURS" ]; then
  send=1; subject="[QE server] ${#problems[@]} problem(s): ${problems[0]}"
fi

if [ "$send" = 1 ]; then
  if [ -z "$ALERT_EMAIL" ] || [ -z "${RESEND_API_KEY:-}" ]; then
    echo "Cannot mail: ALERT_EMAIL or RESEND_API_KEY is empty in $ORACLE/.env" >&2
  else
    from=${RESEND_FROM_EMAIL:-"Q Engineering <info@qengineering.in>"}
    payload=$(jq -n --arg from "$from" --arg to "$ALERT_EMAIL" --arg subject "$subject" --arg text "$body" \
      '{from:$from, to:[$to], subject:$subject, text:$text}')
    curl -fsS --max-time 20 -X POST https://api.resend.com/emails \
      -H "Authorization: Bearer $RESEND_API_KEY" -H 'Content-Type: application/json' \
      --data "$payload" >/dev/null && echo "Mailed $ALERT_EMAIL: $subject" || echo "Mail to $ALERT_EMAIL failed" >&2
  fi
  echo "$current_key $now" > "$STATE"
elif [ ! -f "$STATE" ]; then
  echo "$current_key $now" > "$STATE"
fi
