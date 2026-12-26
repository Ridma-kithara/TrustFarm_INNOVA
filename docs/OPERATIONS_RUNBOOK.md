# TrustFarm INNOVA — Operations Runbook

This runbook covers local/pilot operation of the Docker Compose stack, encrypted logical
backups, restore drills, migrations, transport/TLS, calling/media/push dependencies and
verification. It is engineering documentation, not a certified production operations
manual.

**Authority and status**

- `docs/TRUSTFARM_NEXT_PHASE.md` is the authoritative specification; Parts I–VI are the
  historical audit/planning and earlier-delivery record. **Part VII** (25 December 2026)
  records the follow-on delivery; **Part VIII** (26 December 2026) is the authoritative
  independent final security/reliability audit record and supersedes Part VII where counts
  or status differ (authenticated backup v2/migration, healthchecks, lifecycle revocation,
  CI security gate/exceptions and residual base-image CVEs).
- Owner decisions `TF-DEC-01`–`TF-DEC-41` remain open. Nothing here invents RPO/RTO,
  retention, legal, pricing, hardware certification, security assurance or launch-budget
  commitments.
- Production launch is **not certified** and currently **blocked** by residual base-image
  OS CVEs, missing offsite DR/key custody, unverified external providers/devices and open
  owner decisions. See [Known gaps](#known-gaps-and-external-dependencies).

## 1. Services, ports and volumes

`docker-compose.yml` runs:

| Service | Image / build | Host port | Purpose |
|---|---|---|---|
| `db` | `ops/images/postgres` (pinned `postgres:16` digest, flattened) | `127.0.0.1:5432` | PostgreSQL with RLS/FORCE RLS; owner migrations + runtime `tf_app` role; `setpriv` privilege-drop wrapper |
| `mqtt` | `ops/images/mosquitto` (pinned `eclipse-mosquitto:2` digest, flattened) | `127.0.0.1:1883` | Broker with Dynamic Security plugin; bootstrap script in `mosquitto/entrypoint.sh` |
| `clamav` | `ops/images/clamav` (pinned `clamav/clamav:stable` digest, flattened) | none (private network) | Malware scanning daemon (INSTREAM); downloads signatures on first start |
| `ai_service` | `./ai_service` (non-root uid 10002) | `127.0.0.1:8001` | Trust/forecast/irrigation inference service |
| `backend` | `./backend` (non-root uid 10001) | `127.0.0.1:8000` | FastAPI modular monolith (REST + WebSocket, MQTT ingestion, push worker) |
| `web` | `./web` (Nginx) | `127.0.0.1:3000` → container `8080` | React SPA + `/api/` proxy + security headers; runs as non-root `nginx` user |
| `migrate` | `./backend` one-shot (non-root uid 10001) | — | Runs `python -m app.migrate` with owner credentials before backend starts |

Final images are flattened single-layer filesystems with pinned base digests and runtime
pip removed; optional `demo` tools image (`tools/`) runs as uid 10001.

Persistent named volumes (never delete them to "fix" an application issue):

- `trustfarm_innova2026_pgdata` — PostgreSQL data
- `trustfarm_innova2026_mqttdata` — Mosquitto dynamic-security registry
- `trustfarm_innova2026_media` — chat/voice attachment files (`/var/lib/trustfarm/media`)
- `trustfarm_innova2026_quarantine` — quarantined malicious uploads (`/var/lib/trustfarm/quarantine`, mode 0700)
- `trustfarm_innova2026_clamavdata` — ClamAV signature database

Optional `demo` profile services (`simulator`, `simulator_b`) are for local demonstrations
only and publish legacy shared-topic telemetry when `MQTT_ALLOW_LEGACY=true`; the simulator
image runs as uid 10001.

## 2. Configure, start and upgrade

```bash
cp .env.example .env    # fill placeholders; never commit .env
docker compose up -d --build
docker compose ps
docker compose logs --tail=100 migrate backend web clamav
curl -s http://localhost:8000/health
curl -s http://localhost:8000/ready
curl -s http://localhost:8000/metrics | head
```

- Web workspace: <http://localhost:3000> (sign in with `ADMIN_EMAIL` / `ADMIN_PASSWORD`).
- Use a reverse proxy with HTTPS for any non-local deployment. Browser microphone/camera
  access (voice notes, calls) and Web Push require a secure context (`https://` or
  `localhost`).
- In production set at least `ENVIRONMENT=production`, `ENABLE_DOCS=false`,
  `MQTT_ALLOW_LEGACY=false`, strong unique `POSTGRES_PASSWORD`, `APP_DB_PASSWORD`,
  `JWT_SECRET` (≥32 chars), `ADMIN_PASSWORD` (≥12 chars), `MQTT_PASSWORD`,
  `MQTT_DYNSEC_PASSWORD`, and exact `CORS_ORIGINS`. Startup refuses weak/default secrets
  in production.
- AI model artifacts (`ai_service/models/*.joblib`) are git-ignored and trained on
  synthetic data by default. In a fresh checkout (including CI), train them before starting
  the stack:
  `docker run --rm --user "$(id -u):$(id -g)" -v "$PWD/ai_service/models:/app/models" trustfarm_innova2026-ai_service:latest python /app/train.py`
  (or see `README.md`). Without models `/health` on `ai_service` fails and backend cannot
  start.
- Upgrades: back up first (section 4), then rebuild/recreate with pinned base digests and
  `docker compose up -d`. The one-shot `migrate` service applies new versioned SQL
  migrations idempotently using owner credentials; the runtime backend connects only as
  `tf_app` (no superuser/BYPASSRLS).
- `/health` is liveness; `/ready` checks database, MQTT broker/client, malware scanner
  reachability and signature freshness (`signatures_ok`, age vs
  `CLAMAV_SIGNATURE_MAX_AGE_HOURS`), quarantine capacity/files and media disk free space,
  and push worker running/staleness; `/metrics` exposes request/error/latency, DB pool,
  push worker, MQTT, WebSocket and quarantine/ClamAV gauges without secrets or tenant
  identifiers. ClamAV may take time on first start while signatures download.
- Monitoring example (no secrets printed; set a 0600 passphrase file for authenticated
  backup checks):

  ```bash
  TRUSTFARM_BACKUP_PASSPHRASE_FILE=/run/secrets/trustfarm-backup-pass \
    ops/healthcheck.sh --require-backup --require-encryption --require-auth-key --deep-backup --json
  ```

  Exit codes: 0 healthy (warnings allowed unless `--fail-on-warning`), 1 failed,
  2 usage/configuration error. No external Prometheus/Grafana/paging integration is
  deployed yet; schedule this script/backup healthcheck from cron/systemd monitoring.
- Do **not** run `docker compose down -v`, `docker volume rm` or reset the database unless
  intentional destruction of existing data is approved.
- Simulators: `docker compose --profile demo up -d simulator simulator_b`; for provisioned
  per-device telemetry see `README.md` and `firmware/esp32/README.md`.

## 3. Migrations and clean-database check

Migrations live in `backend/app/migrations/` and run in one transaction each, recording
versions in `schema_migrations`:

- `001_platform.sql` — multi-tenant schema, legacy backfill, roles/RLS foundations
- `002_rls_returning_policies.sql` — tenant-less `INSERT … RETURNING` policies
- `003_session_org.sql` — active organisation persisted on sessions
- `004_dead_letter_replay_policy.sql` — platform-only dead-letter replay policy
- `005_auth_rls.sql` — RLS hardening for auth/session/token tables
- `006_communication.sql` — messaging, attachments, reactions, calls; RLS + FORCE RLS
- `007_security_push_calls.sql` — attachment scan metadata, `upload_quarantine`,
  `push_devices`, notification categories/timezone, delivery retry fields; RLS + FORCE RLS

Run manually when needed:

```bash
docker compose run --rm --no-deps migrate
```

Repeatable clean-database verification:

```bash
ops/clean_db_check.sh
```

**Fresh clean-DB verification (latest executed evidence: `docs/evidence/clean_db_migration.txt`):**

- Disposable `postgres:16` attached only to the Compose network with random credentials;
  final migration/backend image; removed on exit. No live volume is touched.
- Run 1 applied `001`–`007`; run 2 was idempotent (`Applied: []`).
- Resulting schema: **55 public tables, 55 with RLS enabled, 54 forced (all tenant tables;
  `schema_migrations` has RLS without FORCE), 70 policies**.
- `tf_app`: `rolsuper=f`, `rolbypassrls=f`, `rolcreatedb=f`, `rolcreaterole=f`, `rolcanlogin=t`.
- Empty-context `tf_app` queries returned 0 rows for organisations, users, farms, zones,
  conversations, messages, devices, push_devices, notifications, upload_quarantine and
  notification_deliveries.
- Seeded organisations `demo-farm,platform`; disposable backend `/health` and `/ready` 200;
  seeded admin login 200 with both memberships; fresh customer `/zones` and field tasks
  returned `[]`; push worker inactive in the MQTT/broker-disabled DB-only probe; result
  `CLEAN_DB_BACKEND_OK`.

The operator can repeat the check with any disposable PostgreSQL 16 instance; never point
a clean-DB test at the live volume. Live QA verification helpers live in `tests/harness.py`
(`cleanup_qa()` removes only `qa_e2e_*`/`qa-e2e-*` fixtures).

## 4. Backups

`ops/backup.sh` performs a **logical** backup of the live Compose database and media volume:

```bash
ops/backup.sh                       # writes backups/trustfarm-<UTC timestamp>/
ops/backup.sh /secure/path/backup   # custom destination
```

Authenticated encryption (recommended; minimum 16-character passphrase):

```bash
export TRUSTFARM_BACKUP_PASSPHRASE_FILE=/run/secrets/trustfarm-backup-pass  # 0600 file, preferred
ops/backup.sh
ops/backup.sh --strict-encryption  # or TRUSTFARM_BACKUP_REQUIRE_ENCRYPTION=1 to refuse plaintext
```

Backup format v2 (TFBK2, encrypt-then-MAC):

- Each payload (`db.dump.enc`, `media.tar.gz.enc`) and the encrypted manifest
  (`manifest.json.enc`) is a binary envelope: magic `TFBK2\0`, 4-byte header length,
  canonical JSON header, OpenSSL salted AES-256-CBC ciphertext, and a 32-byte HMAC-SHA256
  tag over magic + length + header + ciphertext. Default KDF is PBKDF2-HMAC-SHA256 with
  600,000 iterations and a fresh random 8-byte salt per file (bounded
  `TRUSTFARM_BACKUP_PBKDF2_ITERATIONS` 100,000–2,000,000). The MAC key is independently
  derived with PBKDF2-HMAC-SHA256 over `TFBK2-MAC-v1:` + salt, domain-separated from the
  encryption derivation. The HMAC is verified in constant time **before** decryption, so a
  wrong passphrase or modified/truncated header/ciphertext/tag never yields plaintext.
- Payload and manifest files are written atomically with mode `0600`; the backup directory
  contains no plaintext payload or manifest. Passphrase files must be regular files with no
  group/world permissions (`0600`); passphrase contents are never printed or committed.
  Plaintext staging is removed.
- `TRUSTFARM_BACKUP_REQUIRE_ENCRYPTION=1` (or `--strict-encryption`) fails the backup if no
  passphrase is configured; otherwise the script warns and writes a legacy plaintext backup
  with `encrypted=false` in the manifest.
- Output directory (v2): `db.dump.enc`, `media.tar.gz.enc`, `manifest.json.enc`,
  `SHA256SUMS` (outer SHA-256 checksums for all three stored payloads). The encrypted
  manifest holds UTC timestamp, git commit, file sizes, stored and plaintext SHA-256
  digests, applied migrations, encryption parameters (`TFBK2`, AES-256-CBC,
  PBKDF2-HMAC-SHA256, iterations, HMAC-SHA256, encrypt-then-MAC, encrypted manifest),
  `offsite` state and `contains_customer_data: true`.

Optional controls:

- `TRUSTFARM_BACKUP_RETENTION_DAYS` — positive integer; prunes older `trustfarm-*` backup
  directories under `backups/` only.
- `TRUSTFARM_BACKUP_OFFSITE_CMD` — opt-in shell hook invoked with the backup directory as
  `$1` after the local backup completes; failure exits non-zero and keeps the local copy.
  **No offsite upload runs unless explicitly configured**; manifest `offsite` records
  `not_configured` or `hook_configured`.
- Legacy v1 backups (plaintext `manifest.json` + unkeyed `SHA256SUMS`, optionally bare
  AES-256-CBC payloads) remain restorable with an explicit unauthenticated warning. Convert
  an old backup **without modifying or deleting it**:

  ```bash
  ops/migrate_backup.sh <legacy-backup-dir> <new-output-dir>
  ```

  This writes an authenticated v2 backup into a new directory and preserves the original
  legacy backup byte-for-byte. After migration, set
  `TRUSTFARM_STRICT_BACKUP_FORMAT=1` during restore to refuse legacy backups before any
  target change.

Backup monitoring:

```bash
# 0600 passphrase file optional: verifies structure/outer hashes without it;
# with it verifies authenticated manifest + envelopes (--deep decrypts payloads).
TRUSTFARM_BACKUP_PASSPHRASE_FILE=/run/secrets/trustfarm-backup-pass \
  python3 ops/backup_healthcheck.py --max-age-hours 24 --require-encryption --require-auth-key --deep --json
ops/healthcheck.sh --require-backup --require-encryption --require-auth-key --deep-backup --json
```

`ops/backup_healthcheck.py` checks freshness (default 24 h), private permissions, safe
`SHA256SUMS`, manifest schema/encryption metadata and authenticated integrity; legacy
backups are always reported unauthenticated. Exit codes: 0 healthy, 1 failure, 2
usage/config error. `ops/healthcheck.sh` combines `/ready`, backup health and disk free-space
checks for monitoring/cron. **No external alerting integration is configured yet.**

Important controls and limits:

- Backups contain **customer data and message attachments**; the default `backups/`
  directory is git-ignored and the script uses private permissions. Restrict and protect
  copies and store the passphrase separately from backups (e.g. a secrets manager/KMS).
- There is **no offsite upload by default**, no configured schedule or external
  alerting/SIEM integration, and no WAL archiving or point-in-time recovery (PITR)
  configured. Monitoring scripts exist but must be wired to operational alerting by the
  operator.
- Target RPO/RTO, retention period, encryption key custody/KMS and offsite storage are open
  owner decisions (`TF-DEC-21`, `TF-DEC-37`, `TF-DEC-40`). Until approved and implemented,
  treat RPO/RTO as **undefined** and do not claim production DR readiness.
- Keep an encrypted copy outside the primary host and test the restore procedure before
  relying on it. Losing the passphrase makes encrypted backups unrecoverable.

## 5. Restore and restore drills

### 5.1 Rehearsed drill (recommended default)

```bash
ops/restore_drill.sh              # deletes temporary backup/container/media on exit
ops/restore_drill.sh --keep-backup
```

`ops/restore_drill.sh`:

1. Generates ephemeral random passphrases in a private `0700` temp dir (never recorded in
   the backup or evidence) and runs `ops/backup.sh` into a temporary `backups/drill-*`
   directory (v2 authenticated envelope).
2. Starts a disposable `postgres:16` container with random credentials (never mounts the
   live volume).
3. Proves a wrong passphrase is rejected before any target change; rejects tampered DB
   ciphertext, media tag and encrypted manifest (each with recomputed outer SHA-256),
   truncated DB envelope, missing media envelope and modified envelope header; proves failed
   attempts leave DB/media untouched; exercises legacy v1 encrypted/plaintext restore with
   warning, strict-mode refusal, non-destructive `ops/migrate_backup.sh` conversion and
   restored migrated backups; interrupts a restore and proves database rollback plus
   untouched media with no leftover staging.
4. Compares per-table row counts between live and restored databases, verifies 55
   RLS-enabled tables / 70 policies / migrations `001`–`007`, compares media member hashes,
   and writes `docs/evidence/restore-drill.json`.
5. Removes disposable resources and the temporary passphrases. No backup data leaves the
   host; offsite upload is disabled during drills.

Latest drill (2026-12-26T03:20:40Z, `docs/evidence/restore-drill.json`): **PASSED** —
TFBK2 v2 authenticated envelope, encrypted manifest, no plaintext in backup directory,
outer SHA-256 and envelope HMAC verified before decrypt, wrong passphrase rejected before
target changes, 7/7 adversarial cases rejected, legacy compatibility/strict refusal/
non-destructive migration passed, interrupted restore rolled back atomically, **55
RLS-enabled tables, 70 policies, migrations `001`–`007`**, matching source/restored counts
(organisations 2, users 1, farms 1, zones 2, readings 13,900, audit_logs 1,009,
conversations/messages/attachments 0 at drill time), and 53 media files / 258,048 bytes
restored with hashes verified. Offsite upload disabled.

### 5.2 Manual restore

```bash
export TRUSTFARM_BACKUP_PASSPHRASE_FILE=/run/secrets/trustfarm-backup-pass  # 0600
# Set TRUSTFARM_STRICT_BACKUP_FORMAT=1 to refuse legacy unauthenticated backups.
ops/restore.sh <backup-dir> \
  --target-container <explicit-postgres-container> \
  [--db-user postgres] [--db-name trustfarm] \
  [--media-dir <destination-dir>] [--create-db]
```

- Verifies outer `SHA256SUMS` before touching the target; for v2 verifies the encrypted
  manifest and both file envelopes with constant-time HMAC-SHA256 **before** decryption,
  decrypts only into a private temporary directory, validates manifest plaintext
  hashes/sizes, and refuses legacy backups when `TRUSTFARM_STRICT_BACKUP_FORMAT=1`. A
  legacy backup restores with an explicit warning (unauthenticated outer checksums only);
  migrate it with `ops/migrate_backup.sh` and prefer strict mode.
- Refuses unknown/missing target containers and refuses to restore into the live Compose
  `db` container unless `ALLOW_LIVE_RESTORE=1` is explicitly set after an approved change
  window. Database restore runs in a single transaction (`pg_restore --clean --if-exists
  --no-owner --exit-on-error --single-transaction`), rolling back on failure. Media
  extraction is staged separately and only applied after DB success; a failed/interrupted
  restore leaves the media target untouched and cleans temporary files.
- Creates the `tf_app` role if absent, optionally creates the database, and prints row
  counts and RLS/policy counts. Media member hashes are compared against the manifest when
  applicable.
- Restoring into the live database is destructive/overwrites current data; stop `backend`
  and `web` (or switch traffic) first, take a fresh safety backup, and follow change
  control. Restoring into a **new** PostgreSQL container and cutover is safer. Never
  restore into a shared/production database without approval.
- This is logical dump/restore only. It cannot recover changes made after the dump, and
  does not provide PITR. Media restore is optional; if `--media-dir` is omitted, restore
  media separately into the backend's `/var/lib/trustfarm/media` volume with correct
  ownership.

## 6. TLS, MQTT and network exposure

- Compose publishes all host ports on `127.0.0.1` only; ClamAV has no host port. For
  multi-host or production access, put the web/API behind an HTTPS reverse proxy with
  approved TLS configuration and firewall; do not expose PostgreSQL/MQTT/ai_service
  directly.
- Mosquitto defaults to plaintext listener on `1883` for local development. Optional
  config fragments go in `mosquitto/conf.d/` (mounted read-only; see
  `mosquitto/conf.d/README.md`). **Never commit certificates or private keys** — mount
  them at runtime from deployment secrets. For broker TLS use port `8883`, set
  `MQTT_TLS=true` and `MQTT_TLS_CA` for the backend (and firmware), and update the
  firmware build/CA accordingly (`firmware/esp32/README.md`).
- Set `MQTT_ALLOW_LEGACY=false` in production so the legacy shared-topic bridge is off.
- Web security headers (CSP, Permissions-Policy, X-Frame-Options, nosniff, Referrer-Policy,
  COOP) are set in `web/security-headers.conf`; backend sets matching defensive headers.

## 7. Calling, media scanning and push dependencies

### 7.1 Calls

- WebRTC calls use a peer-to-peer **mesh**, capped at **4 participants** server-side
  (`CALL_MAX_PARTICIPANTS`, default 4). No SFU/MCU is deployed; `/chat/ice-config` reports
  `sfu.configured=false` and `WEBRTC_SFU_NOTE` is surfaced honestly in the UI.
- Configure `WEBRTC_STUN_URLS` (comma-separated) and optionally static `WEBRTC_TURN_URL`,
  `WEBRTC_TURN_USERNAME`, `WEBRTC_TURN_CREDENTIAL`, or preferably TURN REST ephemeral
  credentials with `WEBRTC_TURN_SHARED_SECRET`, `WEBRTC_TURN_URLS`, `WEBRTC_TURN_REALM`,
  `WEBRTC_TURN_TTL_SECONDS` (matching coturn `--use-auth-secret`). ICE config is served to
  authenticated clients via `/chat/ice-config`; credentials are client-visible by design,
  so use short-lived credentials.
- Without STUN/TURN, calls work only on friendly/LAN paths and can fail across NATs or
  restrictive enterprise networks. There is **no E2EE** claim, no background/network
  quality telemetry certification, and no working production call/group-call verification
  against an external TURN/SFU provider or physical devices.

### 7.2 Attachment malware scanning (ClamAV)

- `CLAMAV_ENABLED=true` by default; Compose starts private `clamav/clamav:stable` with the
  `clamavdata` and `quarantine` volumes. First start waits for signature download.
- Uploads are validated (MIME allowlist, magic bytes, extension, 10 MiB default limit) and
  scanned before storage. `CLAMAV_FAIL_CLOSED=true` rejects uploads if the scanner is
  unavailable/errors; malicious files are quarantined in the private quarantine volume with
  metadata in `upload_quarantine`, and never served. `CLAMAV_REQUIRE_CLEAN_DOWNLOAD=true`
  blocks downloads of non-clean attachments.
- Scan state (`clean`, `quarantined`, `error`, `unscanned`) and engine metadata are stored
  and returned to participants. If scanning is explicitly disabled, uploads are marked
  `unscanned` and UI copy states they have not been malware-scanned; unscanned files are
  never treated as clean.
- Engine status checks signature freshness (database `daily.cld`, max age
  `CLAMAV_SIGNATURE_MAX_AGE_HOURS` default 72 h) and reports `signatures_ok`/age on
  `/ready`; quarantine capacity/free-space checks (`QUARANTINE_MIN_FREE_MB`,
  `QUARANTINE_MAX_BYTES`) are exposed on `/ready` and `/metrics`. Quarantine writes fail
  closed (HTTP 503 + audit event) if malware is detected but quarantine storage is
  unavailable.
- Verified locally by `communication_test.py` with a clean upload and EICAR test signature
  quarantine; unit tests cover signature freshness/staleness, capacity limits and
  filesystem failures. **Remaining operational gaps:** no external alerting integration is
  deployed for freshness/capacity failures, no archive-bomb/AV-evasion corpus testing, and
  `CLAMAV_ENABLED=false` behaviour must be explicitly reviewed (uploads are marked
  `unscanned`, never clean).

### 7.3 Notifications and push

- `PUSH_WORKER_ENABLED=true` starts the background delivery worker; `/ready` reports
  `push_worker` with running/stale state, last success/error ages and consecutive errors
  (staleness threshold `PUSH_WORKER_MAX_STALENESS_SECONDS`). `/metrics` exposes worker
  counters. Per-user notification preferences support categories, quiet hours
  (timezone + allow-critical), mute and in-app inbox read state.
- Device registry (`/api/v1/push/devices`, `/api/v1/push/config`,
  `/api/v1/platform/push/status`) supports web/android/ios tokens stored hashed, refresh,
  reassignment, revocation, per-user cap and invalid-token cleanup. Previews are sanitised
  and chat push payloads never include message text.
- Lifecycle revocation: suspending/revoking/removing a member revokes sessions and wipes
  push device token/p256dh/auth material; suspending/closing an organisation or revoking
  access cancels queued deliveries with explicit reasons (`membership_inactive`,
  `organization_inactive`, `organization_closing`, etc.) and disables push devices.
- Push worker duplicate/retry behaviour is protected by DB uniqueness/dedup and bounded
  attempts with backoff; restart resumes pending deliveries without duplicating sent rows.
  Unit/communication tests cover failure/retry/revocation races.
- Providers are **unconfigured by default** and record `not_configured` deliveries. To
  enable live push, supply server-side secrets outside the repository:
  - Web Push: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` (service worker
    `web/public/push-sw.js`; RFC 8291 aes128gcm implementation in `backend/app/push.py`).
  - Android FCM HTTP v1: `FCM_PROJECT_ID`, `FCM_SERVICE_ACCOUNT_FILE` (secret file path).
  - iOS APNs token auth: `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_BUNDLE_ID`,
    `APNS_PRIVATE_KEY_FILE`, `APNS_USE_SANDBOX`.
- Native FCM/APNs SDK plugins are not bundled in the Flutter build; mobile push settings
  expose real provider status and a manual provider-token registration dialog. Live
  delivery has **not** been verified without provider credentials.
- Email/SMS delivery providers and a generic webhook/outbox integration remain not
  implemented (see section 11).

## 8. Assistant (AGRO) and Gemini configuration

- AGRO is **advisory only** — no equipment/pump/valve actuation exists. It uses
  tenant-scoped, authorised farm context and returns deterministic fallback answers when
  the provider is unconfigured/unavailable/quota-limited.
- Live Gemini integration is server-side via the official `google-genai` SDK and requires
  an owner-supplied `GEMINI_API_KEY` in the **server-side** `.env`/secret manager.
  **Never** put the key in chat, source, docs, logs, browser storage or mobile builds.
  Leave blank to run deterministic fallback; enable tenants via
  `ASSISTANT_ENABLED_DEFAULT=true` and the subscription entitlement `assistant_enabled`.
- Live Gemini generation has **not** been verified because no valid key was supplied;
  the provider adapter, streaming, fallback, guardrails, quotas and isolation are tested
  with mocks/fallback only. See `docs/evidence/unit_test.txt` and `platform_test.txt`.

## 9. Security, secrets, dependency checks and CI gate (latest executed 2026-12-26)

Full raw evidence is in `docs/evidence/security_scan.txt`; Part VIII of
`docs/TRUSTFARM_NEXT_PHASE.md` is the authoritative summary.

**Authorized CI/security gate (implemented and locally executed):**

- `.github/workflows/security.yml` runs on push to `main`, pull requests, daily 02:17 UTC
  schedule and manual dispatch: policy/backup/healthcheck/gate tests, checksum-verified
  Gitleaks directory + full-history scan, checksum-verified Trivy + pinned Bandit/pip-audit/
  Semgrep scans via `ops/security_gate.sh`, and a Compose integration job (build, train
  synthetic models, start, `/ready` poll, unit/platform/communication/IoT/smoke tests,
  clean-DB check, restore drill). CI generates an ephemeral `.env` (values never logged)
  and uploads reports as artifacts. **The workflow has not yet been executed on GitHub from
  this local environment**; YAML and shell blocks were syntax-validated and the gate script
  was executed locally against final images. GitHub-side validation is required on push.
- `ops/security_gate.py` evaluates fresh Trivy image/fs/config, Bandit, Semgrep, pip-audit
  and npm-audit JSON reports against the narrow, expiring register
  `ops/security_exceptions.json` (91 exact records: 86 vulnerability ID + package + severity
  + image-scope entries covering 298 image occurrences, 1 exact secret image/rule/path, 3
  exact misconfiguration target/rule entries covering 6 fs+config appearances, 1 exact SAST
  tool/rule/path; all rationale-documented and expiring **2027-03-31**). Any new Critical/
  High vulnerability, secret, HIGH misconfiguration, blocking SAST finding, HIGH Bandit
  finding, dependency advisory, malformed/missing report or expired exception fails the
  gate. No path/keyword/severity-wide suppressions. Unit tests: 8/8 pass.
- Latest local gate run (`ops/security_gate.sh`, 2026-12-26): **PASS**, 0 violations, 306
  applied exceptions, 2 non-blocking warnings (3 Semgrep TypeScript partial-parse errors
  reviewed separately; 458 Trivy MEDIUM findings non-blocking).
- **Trivy DB snapshot caveat:** local image/fs/config scans used cached Trivy DB updated
  `2026-12-24T19:11:03Z` (refresh timed out on network egress; `--skip-db-update` used).
  CI runs without `--skip-db-update` to fetch current data; re-run before release.

**Container images (final flattened, pinned-digest builds):**

| Image | Total | Critical | High | Medium | Low | Unknown | Secrets | Fixable C/H |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| backend | 214 | 0 | 53 | 74 | 68 | 19 | 0 | 0 |
| migrate | 214 | 0 | 53 | 74 | 68 | 19 | 0 | 0 |
| ai_service | 214 | 0 | 53 | 74 | 68 | 19 | 0 | 0 |
| tools (also simulator/simulator_b) | 214 | 0 | 53 | 74 | 68 | 19 | 0 | 0 |
| db | 422 | 1 | 85 | 162 | 151 | 23 | 1 | 0 |
| web / mqtt / clamav | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |

- 27 unique CVE IDs across 86 vulnerability/package pairs, all unfixed Debian 13 trixie OS
  packages inherited from pinned base images (0 `FixedVersion` reported, 0 fixable):
  - Shared app images (53 High occurrences each; 16 unique IDs): `CVE-2025-69720`
    (ncurses), `CVE-2026-119373`, `CVE-2026-119374`, `CVE-2026-119379`, `CVE-2026-119586`,
    `CVE-2026-154739`, `CVE-2026-154740` (libsqlite3-0), `CVE-2026-146838` (glibc),
    `CVE-2026-16742` (systemd), `CVE-2026-54369` (libacl1), `CVE-2026-76642`,
    `CVE-2026-78408`, `CVE-2026-78409`, `CVE-2026-78410` (util-linux), `CVE-2026-91094`
    (dpkg), `CVE-2026-9538` (perl-base).
  - DB image (86 occurrences, 85 High + **1 Critical**; 27 unique IDs, 11 DB-only):
    **Critical** `CVE-2026-6653` (libxml2); DB-only High `CVE-2026-137717`,
    `CVE-2026-144713`, `CVE-2026-144715` (krb5), `CVE-2026-24882` (gnupg), `CVE-2026-74860`,
    `CVE-2026-86138`, `CVE-2026-86140`, `CVE-2026-86142`, `CVE-2026-86143`, `CVE-2026-86144`
    (libxml2), plus DB occurrences of the shared IDs. Exact package pairs are recorded in
    `ops/security_exceptions.json` and `docs/evidence/security_scan.txt`.
  - **Remediation/status:** production remains **BLOCKED** while Critical/High persist.
    Remediate by refreshing the pinned base-image digests when upstream fixes publish,
    re-running Trivy and removing/renewing exceptions before **2027-03-31**; do not upgrade
    PostgreSQL major versions blindly.
- The 1 DB secret is `/etc/ssl/private/ssl-cert-snakeoil.key` (upstream Debian ssl-cert demo
  key in the pinned `postgres:16` base image; not a TrustFarm credential, not used by any
  TLS endpoint, exact narrow exception).
- Images are flattened single-layer `FROM scratch` runtime filesystems with pinned base
  digests, pip removed from runtime, a `setpriv` wrapper replacing gosu in the DB image, and
  non-root services (backend/migrate/tools 10001, ai_service 10002, web nginx uid 101).

**Other fresh scans (2026-12-26):**

- Custom high-signal secret scan: 318 text files, 0 hits; `.env` ignored/untracked; 0
  tracked key/cert files; 0 client-side Gemini key values; firmware source has no
  `setInsecure()` usage.
- Gitleaks 8.30.1: directory scan 0 leaks; full git history scan (31 commits at scan time)
  0 leaks with `--redact`. `.gitleaks.toml` retains only two line-targeted regex allows for
  confirmed historical documentation false positives; no path-wide exemptions.
- Bandit 1.8.6: 10,106 LOC, 20 Low (B105/B110), **0 Medium, 0 High**, 0 `#nosec`.
- Semgrep 1.136.0 (`p/security-audit`): 1 WARNING (`backend/app/push.py` P-256 key size —
  required by RFC 8291 Web Push, exact SAST exception) and 3 TypeScript partial-parse
  errors; 0 high/critical findings.
- Trivy filesystem/config: 0 lockfile vulnerabilities and 0 secrets; 3 HIGH `DS-0002`
  root-user notes on derived `ops/images/{postgres,mosquitto,clamav}` Dockerfiles (upstream
  entrypoint starts root then drops privileges; exact exceptions) and 7 LOW `DS-0026`
  HEALTHCHECK notes (Compose supplies service healthchecks).
- pip-audit: backend container freeze (51 packages) and ai_service freeze (29 packages)
  report 0 vulnerabilities; `npm audit --omit=dev` in `web/`: 0 vulnerabilities.
- Live HTTP headers, non-root runtime users, loopback-only published ports, `/ready` and
  `/metrics` no-secret behavior re-verified; see `docs/evidence/security_scan.txt`.
- **Limitations:** no independent penetration test, authenticated DAST or third-party code
  audit was performed. Never paste `.env`/secrets into tickets/chat/logs.

## 10. Verification quick reference and evidence index

| Check | Command | Latest result / evidence |
|---|---|---|
| Backup crypto tests | `python3 tests/backup_crypto_test.py` | 6/6 passed |
| Backup healthcheck tests | `python3 tests/backup_healthcheck_test.py` | 7/7 passed |
| Healthcheck CLI tests | `python3 tests/healthcheck_cli_test.py` | 6/6 passed |
| Security gate policy tests | `python3 tests/security_gate_test.py` | 8/8 passed |
| Unit tests | `docker compose exec -T backend python - < tests/unit_test.py` | 41/41 OK — `docs/evidence/unit_test.txt` |
| Platform integration | `python3 tests/platform_test.py` | 39/39 — `docs/evidence/platform_test.txt` |
| Communication/ClamAV/push | `python3 tests/communication_test.py` | 7/7 — `docs/evidence/communication_test.txt` |
| IoT/MQTT | `python3 tests/iot_test.py` | 18/18 — `docs/evidence/iot_test.txt` |
| Smoke (twice) | `python3 tests/smoke_test.py` | 31/31 ×2 — `docs/evidence/smoke_test.txt` |
| Load (k6) | `K6_BIN=/path/to/k6 python3 tests/load_test.py` | Prior run (unchanged load scope): 5,614 req, 93.54 req/s, 0% failed, p95 261.36 ms, 802 iterations — `docs/evidence/load_test.txt` |
| Clean-DB migrations | `ops/clean_db_check.sh` (disposable postgres:16) | Passed 2026-12-26: migrations 001–007, rerun `Applied: []`, 55 tables/55 RLS/54 forced/70 policies, probes 0, backend `/health`+`/ready` 200 — `docs/evidence/clean_db_migration.txt` |
| Authenticated restore drill | `ops/restore_drill.sh` | Passed 2026-12-26: TFBK2 v2 HMAC + encrypted manifest, wrong passphrase + 7 adversarial cases rejected, legacy strict refusal + non-destructive migration, interrupted restore rollback, rows/RLS/media match — `docs/evidence/restore-drill.json` |
| Firmware compile | `cd firmware/esp32 && pio run` | Prior run (unchanged firmware): SUCCESS compile only — `docs/evidence/firmware_compile.txt` |
| Mobile analyze/tests | `cd mobile && flutter analyze && flutter test` | Fresh 2026-12-26: no issues; 27 tests passed — `docs/evidence/mobile_flutter.txt` |
| Browser/UI/a11y | Playwright Chromium/WebKit/Firefox desktop+mobile | Fresh 2026-12-26: 6 runs/132 routes, 0 errors/overflow/unnamed controls — `docs/evidence/browser_audit.txt` / `.json` |
| Authorized security gate + scans | `ops/security_gate.sh` / `.github/workflows/security.yml` | Fresh 2026-12-26 local gate PASS, 0 violations, 306 narrow exceptions; residual CVEs in §9 — `docs/evidence/security_scan.txt` |

Cleanup after tests:
`python3 -c "import sys; sys.path.insert(0, 'tests'); import harness; print(harness.cleanup_qa())"`.
It removes synthetic `qa_e2e_*`/`qa-e2e-*` organisations, users, devices and zones only;
never run destructive cleanup against real tenants.

## 11. Known gaps and external dependencies

- **Production readiness is NOT claimed and is currently BLOCKED:** residual unfixed
  base-image OS CVEs include 1 Critical (`CVE-2026-6653`, libxml2 in the DB image) and 85
  High occurrences in DB / 53 High occurrences per app image across 27 unique CVE IDs
  (0 fixable in the pinned digests; exception expiry 2027-03-31). Refresh base digests when
  upstream fixes publish and re-run the gate before any release.
- **Owner decisions** `TF-DEC-01`–`TF-DEC-41` remain open; no business/legal/commercial,
  retention, erasure, legal-hold, RPO/RTO or risk-acceptance defaults were invented
  (`TF-DEC-08`, `TF-DEC-21`, `TF-DEC-23`, `TF-DEC-24`, `TF-DEC-37`, `TF-DEC-39`,
  `TF-DEC-40`, `TF-DEC-41` included).
- **CI/assurance:** `.github/workflows/security.yml` is implemented and syntax-validated but
  not executed on GitHub Actions from this environment; GitHub-side validation is pending.
  No independent penetration test, authenticated DAST, third-party audit or production
  SIEM/alerting integration has run.
- **Backups/DR:** authenticated TFBK2 v2 envelopes, encrypted manifest, legacy migration
  and drills are implemented/verified, but there is no off-host encrypted destination,
  KMS/passphrase custody policy, configured schedule, external monitoring/alerting
  integration, approved RPO/RTO, WAL archiving or PITR. Backup/restore is logical only.
  Backup monitoring scripts exist (`ops/backup_healthcheck.py`, `ops/healthcheck.sh`) but
  must be wired to operator alerting.
- **Runtime observability:** `/ready`, `/metrics` and healthcheck scripts exist and were
  verified, but no Prometheus/Grafana/log-aggregation/SIEM/paging stack is deployed; MQTT
  TLS listener, TLS certificates/reverse proxy, rate/abuse monitoring and capacity
  dashboards remain operational tasks.
- **Multi-tenant data lifecycle:** full logical backup/restore and lifecycle revocation are
  implemented, but tenant-granular export/restore/reconciliation (M42), customer erasure/
  anonymisation workflows and approved retention policies are not implemented/decided.
- **Live Gemini generation** waits on an owner-supplied server-side `GEMINI_API_KEY`;
  provider adapter/guardrails/fallback are mock/fallback-tested only.
- **Calls** need deployed external TURN/SFU for broad network reliability (currently mesh
  max 4, no SFU, no E2EE, no remote call media verification).
- **Push** providers await server-side VAPID/FCM/APNs credentials; live delivery is
  unverified and mobile has no native push SDK plugin.
- **Email/SMS delivery providers**, billing/payment provider, SSO/SCIM, custom roles,
  personal API tokens/webhooks, offline write sync, signed OTA/secure boot, legacy migration
  importers, tariff/M&V, weather SLA, BYOK/KMS and PHI register (M40–M46) remain not
  implemented/blocked; see Parts VII–VIII of `docs/TRUSTFARM_NEXT_PHASE.md`.
- **ClamAV** freshness/quarantine capacity checks and fail-closed behaviour are implemented
  and locally verified (clean/EICAR/fail-closed); external alerting for freshness/capacity
  failures, archive/evasion testing and explicit `CLAMAV_ENABLED=false` unscanned review
  remain operational tasks. If disabled, uploads are marked unscanned and must never be
  treated as clean.
- **Firmware** compiles cleanly for `esp32dev` but was not flashed or tested on hardware;
  no sensors/HIL were available; MQTT TLS is off by default locally.
- **Mobile** Flutter app was statically analyzed and tested with mocked HTTP/secure
  storage; no Android/iOS device/emulator or physical iPhone/iPad run was possible. Native
  attachment picker/voice recording/WebRTC media/FCM/APNs plugins are not bundled.
  App-store packaging/signing was not performed.
- **Browser matrix** was exercised with Playwright Chromium/WebKit/Firefox on desktop and
  mobile viewports, not physical handset browsers or assistive technology.

## 12. Troubleshooting

```bash
docker compose ps
docker compose logs -f backend clamav
docker compose exec db psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c \
  "SELECT version, applied_at FROM schema_migrations ORDER BY version;"
curl -s http://127.0.0.1:8000/ready
curl -s http://127.0.0.1:8000/metrics | head -40
TRUSTFARM_BACKUP_PASSPHRASE_FILE=/run/secrets/trustfarm-backup-pass \
  ops/healthcheck.sh --require-backup --require-encryption --require-auth-key --json
```

- `/ready` returns 503 with per-check details if the database is not migrated, MQTT
  broker/client is unhealthy, ClamAV is unreachable or signatures are stale, quarantine or
  media disk is below threshold, or the push worker is stopped/stale/erroring. Inspect the
  named check detail; check `migrate` logs, broker/ClamAV health, `.env` passwords and
  `CLAMAV_SIGNATURE_MAX_AGE_HOURS`/capacity thresholds (`QUARANTINE_MIN_FREE_MB`,
  `QUARANTINE_MAX_BYTES`). ClamAV first start can take time to download signatures; check
  `docker compose logs clamav`. Do not silently disable scanners to clear `/ready`.
- AI service `/health` 503 on a fresh checkout usually means synthetic model `.joblib`
  files were not trained yet; run the model-training command in section 2 or `README.md`.
- Uploads fail closed (503) if ClamAV is unreachable or malware is detected but quarantine
  storage is unavailable/over capacity. Do not disable `CLAMAV_FAIL_CLOSED` in production;
  fix the scanner or capacity instead. Quarantined uploads stay in the private quarantine
  volume and are never served.
- Settings shows `web/android/ios: not configured` until server-side VAPID/FCM/APNs
  credentials are configured; deliveries record `not_configured`. Never put provider
  private keys or service-account JSON in the repo or client code.
- Calls show a TURN-unconfigured warning when no public TURN is configured; configure TURN
  (prefer TURN REST ephemeral credentials) and ensure HTTPS/localhost secure context.
- If tests fail after a fault-injection run, check for leftover synthetic rows using
  `cleanup_qa()`; never fault-inject the seeded demo zones — use disposable QA zones.
- If restore reports authentication failure, verify `TRUSTFARM_BACKUP_PASSPHRASE_FILE` is a
  `0600` file matching the backup passphrase. A wrong passphrase or tampered/truncated
  envelope is rejected before any target change. For legacy v1 backups, restore warns and
  runs without authenticated integrity; convert non-destructively with
  `ops/migrate_backup.sh <legacy-dir> <new-dir>`, then enable strict mode
  (`TRUSTFARM_STRICT_BACKUP_FORMAT=1`). Never print or embed the passphrase in commands,
  logs or tickets.
- `ops/backup_healthcheck.py --deep` returning authentication/decryption failure means the
  passphrase is wrong or the backup is corrupt/tampered; do not overwrite or delete the
  backup until a valid copy is secured. Check freshness warnings if no scheduled backup has
  run within `--max-age-hours`.
- Do not edit or delete `trustfarm_innova2026_mqttdata/dynamic-security.json` manually
  while the broker is running; use backend provisioning/rotation flows and back up first.
