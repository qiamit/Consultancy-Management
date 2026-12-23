# Consultancy Pro → Oracle Cloud (Always Free)

Consultancy Management (QE Consultancy) को Railway से एक Oracle Cloud server पर ले जाने का पूरा kit।
बाकी apps (LIMS, Accounting, Finance, Metallurgy, BIS Record) Railway पर ही रहेंगी।

```
Internet ─► Caddy (HTTPS, अपने-आप certificate)
              ├─ qengineering.in, www          → web app (Vite build)
              ├─ api.qengineering.in           → auth (GoTrue) / rest (PostgREST) / storage / functions
              ├─ mcp.qengineering.in           → MCP server
              └─ pdf.qengineering.in           → PDF service (Chrome)
                         सब ─► Postgres 17.6 (same as Railway)  +  files server की disk पर
```

Server: Ampere A1 (ARM64), 2 OCPU, 12 GB RAM, 150–200 GB disk, Ubuntu 24.04।
Versions Railway जैसे ही हैं: Postgres `supabase/postgres:17.6.1.136`, GoTrue `v2.174.0`, PostgREST `v12.2.12`,
storage-api `v1.24.7` — इसलिए data जैसा का तैसा आ जाता है। सभी images ARM64 पर चलती हैं।

## Files

| File | काम |
| --- | --- |
| `docker-compose.yml` | db, auth, rest, storage, functions, mcp, pdf, caddy |
| `Caddyfile` | HTTPS, web app, API routes + CORS (Railway gateway जैसा) |
| `env.template` | `.env` में कौन-कौन सी settings हैं (असली `.env` कभी commit नहीं होता) |
| `db/roles.sql` | Supabase roles के passwords |
| `scripts/server-bootstrap.sh` | नए server का एक बार setup (Docker, firewall, swap, updates, fail2ban, backup cron) |
| `scripts/make-env-from-railway.mjs` | Mac पर: Railway से secrets लेकर `.env` बनाता है (वही JWT secret → logins/keys/extension चलते रहें) |
| `scripts/deploy.sh` | Server पर: backup, latest main, build, DB migrations, फिर नया version चालू और जाँच |
| `scripts/restore-check.sh` | हर रविवार (backup.sh के साथ): सबसे नया dump एक अस्थायी database में सच में restore करके row counts live से मिलाता है। Live database सिर्फ़ पढ़ा जाता है। गड़बड़ी health-alert.sh की mail में आती है |
| `scripts/migrate-db.sh` | Railway DB → Oracle (Railway सिर्फ़ पढ़ा जाता है) + हर table की row गिनती मिलाना |
| `scripts/migrate-storage.mjs` | Railway bucket की files → server disk (resume हो सकता है) + जाँच |
| `scripts/backup.sh` | रोज़ रात DB backup (14 दिन), हर रविवार files snapshot (4 हफ़्ते), encrypted copy Object Storage में, और (चाहें तो) हर रविवार एक copy owner के Google Drive / OneDrive में |
| `.github/workflows/deploy-oracle.yml` | GitHub से deploy (cutover के बाद हर merge पर अपने-आप) |

## Phase 0 — आपका काम (Oracle account)

1. oracle.com/cloud/free पर account, Home Region **Mumbai / Hyderabad**।
2. **Pay As You Go** में upgrade (free limit में ₹0) + Budget alert ₹100।
3. Instance: Ubuntu 24.04 (aarch64), **VM.Standard.A1.Flex 2 OCPU / 12 GB**, public IP, boot volume 150 GB,
   SSH public key = Mac की `~/.ssh/qe_oracle.pub`।
4. Security List में TCP **80, 443** खोलें।
5. Public IP बताएँ।

## Phase 1 — Server setup (मैं करूँगा)

```bash
# Mac से
ssh -i ~/.ssh/qe_oracle ubuntu@<IP>
# server पर (repo आने से पहले script अकेली copy होती है)
bash server-bootstrap.sh          # GitHub deploy key दिखाएगा → GitHub में read-only जोड़ें → script दोबारा
# Mac पर: test नाम (app.<IP>.sslip.io …) के साथ .env
node deploy/oracle/scripts/make-env-from-railway.mjs --ip <IP>
scp -i ~/.ssh/qe_oracle deploy/oracle/.env ubuntu@<IP>:/opt/qe/app/deploy/oracle/.env
# server पर
bash /opt/qe/app/deploy/oracle/scripts/deploy.sh
```

## Phase 2 — Data copy और test (Railway चलता रहेगा)

```bash
bash /opt/qe/app/deploy/oracle/scripts/migrate-db.sh              # DB copy + row गिनती मिलान
cd /opt/qe/app/deploy/oracle/scripts && npm ci
node migrate-storage.mjs --check-layout                           # test file से path की पुष्टि
node migrate-storage.mjs                                          # 3.8 GB files (बीच में रुके तो दोबारा चलाएँ)
node migrate-storage.mjs --verify                                 # हर file disk पर + 25 random files API से
```

फिर browser में `https://app.<IP-dashes>.sslip.io` खोलकर पूरा app test करें (login, documents, PDF, uploads)।
Renewal reminders यहाँ बंद रहते हैं (`RENEWAL_REMINDERS_DISABLED=1`) ताकि दो जगह से mail न जाए।

## Phase 3 — Cutover (रात में, ~30–60 मिनट)

1. Railway पर functions में `RENEWAL_REMINDERS_DISABLED=1`।
2. Data दोबारा copy: `migrate-db.sh` (पूरा) + `migrate-storage.mjs` (सिर्फ़ नई files) + `--verify`।
3. Mac पर: `make-env-from-railway.mjs --domain qengineering.in` → `.env` server पर → `deploy.sh`।
4. DNS (domain registrar पर): `qengineering.in`, `www`, `api`, `mcp`, `pdf` → A record = Oracle IP
   (Railway वाले CNAME हटाएँ)। Caddy अपने-आप certificates ले लेगा।
5. Test: login, documents, PDF download, file upload/view, MCP, QE extension।
6. GitHub secrets `ORACLE_HOST`, `ORACLE_SSH_KEY` डालें, workflow में `push` चालू करें।
   साथ में `ORACLE_KNOWN_HOSTS` भी डालें (`ssh-keyscan -t ed25519 <ORACLE_HOST>` की line; fingerprint server पर
   `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` से मिलाएँ) — तब workflow सिर्फ़ इसी server key पर चलेगा।
7. Railway की Consultancy services 1 हफ़्ते तक fallback के लिए रखें, फिर बंद करें (आपकी मंज़ूरी से)।

**Rollback:** DNS को वापस Railway पर कर दें — Railway का data cutover तक का है।

## Release और preview

`main` का हर merge अपने-आप live होता है (पहले database backup), `testing` का हर push
https://preview.qengineering.in पर (वही live database, migrations नहीं)। पूरे नियम: `docs/workflow.md`।

## रोज़ का काम

- कुछ नहीं। Security updates अपने-आप (unattended-upgrades), backups रोज़ 02:30 IST।
- महीने में एक बार: `sudo apt upgrade` + `docker compose pull` (मैं कर दूँगा)।
- **Server के अंदर से alert** (`scripts/health-alert.sh`, हर घंटे cron, `server-bootstrap.sh` लगाता है): disk 80 % से
  ऊपर, 36 घंटे से पुराना backup / off-site copy, कोई container बंद, या API / site जवाब न दे → `ALERT_EMAIL` पर mail
  (Resend से; `.env` में `ALERT_EMAIL`, `ALERT_DISK_PCT`, `ALERT_BACKUP_MAX_HOURS`)। एक ही समस्या की mail दिन में एक
  बार, ठीक होने पर "Recovered" mail। हाथ से जाँच: `bash deploy/oracle/scripts/health-alert.sh --print`।
  पुराने server पर cron line जोड़ने के लिए `server-bootstrap.sh` दोबारा चलाएँ (safe to re-run)।
- **Server के बाहर से alert**: UptimeRobot (free) पर दो monitors — `https://qengineering.in` और
  `https://api.qengineering.in/health` (5 मिनट, alert email + SMS/app)। यह owner का एक बार का काम है; server पूरा
  बंद हो तो सिर्फ़ यही बताता है।

## Backups (server के बाहर)

- Bucket `qe-backups` (Hyderabad, Object Storage), rclone remote `ociqe:` (S3 Customer Secret Key) के ऊपर
  encrypted remote `ociqe-crypt:` — bucket में नाम और data दोनों encrypted हैं। `.env`: `BACKUP_RCLONE_REMOTE=ociqe-crypt:qe`।
- हर रात: DB dump + xattrs list → `qe/db/` (30 दिन)। Files → `qe/files/` (sync); बदली/हटाई files
  `qe/files-old/<तारीख>/` में 60 दिन रहती हैं।
- Vault root key `/opt/qe/secrets/pgsodium_root.key` (db container में mount) → `qe/keys/`। Manak passwords,
  AI keys और email secrets की key Vault में इसी root key से encrypted है — dump अकेला कुछ नहीं खोल सकता।
- **Encryption passphrase** सिर्फ़ owner के पास (password manager) — उसके बिना off-site copy नहीं खुलेगी।
  Server खो जाए तो: नए server पर `rclone config` से `ociqe` (नई Customer Secret Key) और `ociqe-crypt`
  (वही passphrase) बनाएँ।

- हर release से पहले का dump (`release-<stamp>.dump`) भी उसी समय `qe/db/` में copy होता है (`deploy.sh`);
  copy न हो पाए तो release नहीं रुकता, log में WARNING आती है और उसी रात का backup उसे दोबारा भेज देता है।

### साप्ताहिक copy — owner के Google Drive / OneDrive में (`BACKUP_WEEKLY_REMOTE`)

Oracle का account ही बंद हो जाए तो server और Object Storage दोनों साथ जाते हैं। इसलिए हर रविवार एक पूरी copy
owner के अपने Google Drive (या OneDrive) में भी जाती है: सबसे नया DB dump, xattrs list, Vault root key और
उस हफ़्ते का files snapshot — folder `<तारीख>/` में। सबसे नए 8 हफ़्ते रहते हैं, पुराने अपने-आप हटते हैं।
यह copy fail हो तो बाकी backup नहीं रुकता; `/opt/qe/backups/backup.log` में `WEEKLY COPY FAILED` लिखा मिलेगा।

**ध्यान:** dump में clients का पूरा data और secrets हैं, और साथ में root key भी जाती है। इसलिए Drive पर सीधे
नहीं, हमेशा rclone के `crypt` remote से भेजें — Drive में सिर्फ़ encrypted files दिखेंगी।

एक बार का setup (server पर `ubuntu` user से; Google Drive का उदाहरण, OneDrive में `drive` की जगह `onedrive`):

```bash
# 1. rclone है या नहीं (server-bootstrap.sh लगा देता है)
rclone version || sudo apt-get install -y rclone

# 2. Google Drive remote बनाएँ
rclone config
#   n (new remote) → name: gdrive → Storage: drive → client_id / client_secret: खाली (Enter)
#   → scope: drive.file वाला विकल्प चुनें (rclone सिर्फ़ अपनी बनाई files देखेगा) → बाकी सब Enter
#   → "Use web browser to automatically authenticate?" पर  n  (server में browser नहीं है)
#   → rclone एक command दिखाएगा:  rclone authorize "drive" "...."
#   → वही command अपने Mac के Terminal में चलाएँ (Mac पर rclone: `brew install rclone`), browser में
#     अपने Google account से Allow करें, Mac पर जो लंबा code छपे उसे server के prompt में paste करें
#   → "Configure this as a Shared Drive?"  n  →  y (ठीक है)

# 3. उसके ऊपर encrypted remote बनाएँ (वही `rclone config`, दोबारा n)
#   name: gdrive-crypt → Storage: crypt → remote: gdrive:QE-Backups
#   → filename encryption: standard → directory names: true
#   → password: y (अपना डालें) या g (rclone बनाए) — इसे password manager में रखें
#   → password2 (salt): g (rclone बनाए) — इसे भी password manager में रखें → y, फिर q
```

**दोनों passwords (password और password2) owner के password manager में रखें।** इनके बिना Drive की copy कभी
नहीं खुलेगी; server पर ये सिर्फ़ `~/.config/rclone/rclone.conf` में हैं (server गया तो वह file भी गई)।

Test (कुछ भी भेजने से पहले):

```bash
rclone lsd gdrive:                                   # Drive से जुड़ा या नहीं (error न आए)
rclone copy --dry-run -v "$(ls -1t /opt/qe/backups/db/qe-*.dump | head -1)" gdrive-crypt:test   # सिर्फ़ दिखाएगा, भेजेगा नहीं
rclone copy -v "$(ls -1t /opt/qe/backups/db/xattrs-*.txt.gz | head -1)" gdrive-crypt:test       # एक छोटी file सच में भेजें
rclone ls gdrive-crypt:test                          # नाम साफ़ दिखे; Drive की website पर QE-Backups में नाम उलझे हुए दिखें
rclone purge gdrive-crypt:test                       # test folder हटाएँ
```

फिर `/opt/qe/app/deploy/oracle/.env` में यह line जोड़ें (container दोबारा चलाने की ज़रूरत नहीं, script हर बार `.env` पढ़ती है):

```bash
BACKUP_WEEKLY_REMOTE=gdrive-crypt:weekly
```

अगले रविवार की सुबह देखें: `grep -i weekly /opt/qe/backups/backup.log` में `weekly copy done` और
`rclone lsf gdrive-crypt:weekly` में उस दिन की तारीख का folder (4 files)। Google Drive में जगह चाहिए:
8 हफ़्ते × (DB dump + files snapshot)। Restore नीचे जैसा ही है, बस `ociqe-crypt:qe/db/…` की जगह
`gdrive-crypt:weekly/<तारीख>/…` (root key: `gdrive-crypt:weekly/<तारीख>/pgsodium_root.key`; files: `files-<stamp>.tar.gz` को
`sudo tar --xattrs --xattrs-include='user.*' -xzf … -C /opt/qe/data` से खोलें)।

Backup सच में restore होता है या नहीं, यह हर रविवार अपने-आप जाँचा जाता है (`scripts/restore-check.sh`, नतीजा
`/opt/qe/backups/restore-check.state`)। हाथ से: `bash /opt/qe/app/deploy/oracle/scripts/restore-check.sh`।

Restore (नए / खाली server पर, app बंद करके; db container चलाने से **पहले** root key वापस रखें):

```bash
sudo rclone --config ~/.config/rclone/rclone.conf copy ociqe-crypt:qe/keys/pgsodium_root.key /opt/qe/secrets/
sudo chown 100:101 /opt/qe/secrets/pgsodium_root.key && sudo chmod 400 /opt/qe/secrets/pgsodium_root.key
rclone copy ociqe-crypt:qe/db/qe-<stamp>.dump /opt/qe/backups/db/
docker compose exec -T db pg_restore -U supabase_admin -d postgres --clean --if-exists < /opt/qe/backups/db/qe-<stamp>.dump
sudo rclone --config ~/.config/rclone/rclone.conf copy ociqe-crypt:qe/files /opt/qe/data/storage
rclone cat ociqe-crypt:qe/db/xattrs-<stamp>.txt.gz | gunzip > /tmp/xattrs.txt
cd /opt/qe/data && sudo setfattr --restore=/tmp/xattrs.txt
```

## Two-Step Login break-glass (दोनों admins का phone खो जाए)

Admins को हर login पर password + authenticator app का 6-digit code चाहिए (migration
`20261030120000_admin_mfa_aal2.sql`). एक admin का phone खोए तो दूसरा admin app में:
Settings → User Management → उस user की row → **Reset Two-Step Login** (shield icon).

दोनों admins के phone खो जाएँ, तभी यह करें (Mac से, server पर):

```bash
ssh -i ~/.ssh/qe_oracle ubuntu@129.225.118.1
cd /opt/qe/app/deploy/oracle

# 1) admin का user id देखें
docker compose --env-file .env exec -T db psql -U supabase_admin -d postgres -c \
  "select id, email from public.user_profiles where role = 'admin';"

# 2) सिर्फ़ उसी एक admin के factors हटाएँ और उसे हर जगह से sign out करें (<ADMIN_ID> बदलें)
docker compose --env-file .env exec -T db psql -v ON_ERROR_STOP=1 -U supabase_admin -d postgres -c "
BEGIN;
DELETE FROM auth.mfa_factors WHERE user_id = '<ADMIN_ID>';
DELETE FROM auth.sessions    WHERE user_id = '<ADMIN_ID>';
INSERT INTO public.audit_log (table_name, row_id, action, changed_via, new_data)
VALUES ('auth.users', '<ADMIN_ID>', 'U', 'break-glass', jsonb_build_object('event', 'mfa_reset_break_glass'));
COMMIT;"
```

(`auth.mfa_challenges` और `auth.mfa_amr_claims` cascade से हट जाते हैं.)
फिर वह admin password से sign in करे → app खुद authenticator setup (QR) दिखाएगा → नया phone scan करें.
उसके बाद वही admin दूसरे admin का **Reset Two-Step Login** app से करे.
`role = 'admin'` या `app_is_admin()` को कभी न बदलें — सिर्फ़ factors हटाने हैं.

## Customer Portal (licensee login)
- Customers sign in at `/portal` (invite only) and see only the licences assigned to them, read-only. Admins manage
  logins from Client Master → row button **Customer Portal**: invite, choose licences, switch off, and tick the files
  shown to the customer.
- The database locks a `customer` login out of every table (restrictive policy `customer_lockout`); customers read only
  through the `portal_*` functions. A table added later gets the lockout automatically after `db:migrate`.
- Invites stay off until `.env` has `CUSTOMER_PORTAL_INVITES=1`. Turn it on only after Railway is shut down and the
  secrets are rotated, then `docker compose up -d functions`.
- Isolation test (on a copy of the database, never needed on live): it makes two test customers in a transaction,
  checks that neither can read anything else, and rolls back.
  ```
  docker compose --env-file .env exec -T db psql -U supabase_admin -d <copy> -v ON_ERROR_STOP=1 -f - < ../../backend/database/tests/portal_isolation.sql
  ```
