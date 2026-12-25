# TrustFarm INNOVA — Operations Runbook

This runbook covers local/pilot operation of the Docker Compose stack, encrypted logical
backups, restore drills, migrations, transport/TLS, calling/media/push dependencies and
verification. It is engineering documentation, not a certified production operations
manual.

**Authority and status**

- `docs/TRUSTFARM_NEXT_PHASE.md` is the authoritative specification; Parts I–VI are the
  historical audit/planning and earlier-delivery record. **Part VII** (25 December 2026)
  records the follow-on delivery (ClamAV, push worker, TURN REST/SFU honesty, encrypted
  backups, security scans, mobile parity) and truthful status of remaining next-phase
  items.
- Owner decisions `TF-DEC-01`–`TF-DEC-41` remain open. Nothing here invents RPO/RTO,
  retention, legal, pricing, hardware certification, security assurance or launch-budget
  commitments.
- Production launch is **not certified** by these scripts or drills. See
  [Known gaps](#known-gaps-and-external-dependencies).

## 1. Services, ports and volumes

`docker-compose.yml` runs:

| Service | Image / build | Host port | Purpose |
|---|---|---|---|
| `db` | `postgres:16` | `127.0.0.1:5432` | PostgreSQL with RLS/FORCE RLS; owner migrations + runtime `tf_app` role |
| `mqtt` | `eclipse-mosquitto:2` | `127.0.0.1:1883` | Broker with Dynamic Security plugin; bootstrap script in `mosquitto/entrypoint.sh` |
| `clamav` | `clamav/clamav:stable` | none (private network) | Malware scanning daemon (INSTREAM); downloads signatures on first start |
| `ai_service` | `./ai_service` | `127.0.0.1:8001` | Trust/forecast/irrigation inference service |
| `backend` | `./backend` | `127.0.0.1:8000` | FastAPI modular monolith (REST + WebSocket, MQTT ingestion, push worker) runs as uid 10001 |
| `web` | `./web` (Nginx) | `127.0.0.1:3000` → container `8080` | React SPA + `/api/` proxy + security headers; runs as non-root `nginx` user |
| `migrate` | `./backend` one-shot | — | Runs `python -m app.migrate` with owner credentials before backend starts |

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
- Upgrades: back up first (section 4), then `docker compose build && docker compose up -d`.
  The one-shot `migrate` service applies new versioned SQL migrations idempotently using
  owner credentials; the runtime backend connects only as `tf_app` (no superuser/BYPASSRLS).
- `/ready` checks database, MQTT broker, malware scanner and push worker; ClamAV may take
  time on first start while signatures download.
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

Encryption (recommended; minimum 16-character passphrase):

```bash
export TRUSTFARM_BACKUP_PASSPHRASE_FILE=/run/secrets/trustfarm-backup-pass  # preferred 0600 file
ops/backup.sh
```

Optional controls:

- `TRUSTFARM_BACKUP_PASSPHRASE_FILE` (preferred) or `TRUSTFARM_BACKUP_PASSPHRASE` — when set,
  payloads are encrypted with OpenSSL AES-256-CBC + PBKDF2-HMAC-SHA256 (200,000 iterations,
  random salt) and plaintext staging data is removed. Without a passphrase the script warns
  and saves plaintext files with `encrypted=false` in the manifest.
- `TRUSTFARM_BACKUP_RETENTION_DAYS` — positive integer; prunes older `trustfarm-*` backup
  directories under `backups/` only.
- `TRUSTFARM_BACKUP_OFFSITE_CMD` — opt-in shell hook invoked with the backup directory as
  `$1` after the local backup completes; failure exits non-zero and keeps the local copy.
  **No offsite upload runs unless explicitly configured**; manifest `offsite` records
  `not_configured` or `hook_configured`.

Output directory contains:

- `db.dump` or `db.dump.enc` — `pg_dump --format=custom --compress=6` (schema, RLS
  policies, grants, data) encrypted when a passphrase is configured
- `media.tar.gz` or `media.tar.gz.enc` — chat/voice attachment volume archive
- `SHA256SUMS` — checksums for the stored payload files
- `manifest.json` — UTC timestamp, git commit, byte sizes, stored and plaintext SHA-256
  digests, applied migrations, `encrypted`, encryption parameters, `offsite` state,
  `contains_customer_data: true`

Important controls and limits:

- Backups contain **customer data and message attachments**; the default `backups/`
  directory is git-ignored and the script uses private permissions. Restrict and protect
  copies and store the passphrase separately from backups.
- There is **no offsite upload by default**, no backup schedule/monitoring/alerting, and no
  WAL archiving or point-in-time recovery (PITR) configured.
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

1. Generates an ephemeral random passphrase in a private temp directory (never recorded in
   the backup or evidence) and runs `ops/backup.sh` into a temporary `backups/drill-*`
   directory.
2. Starts a disposable `postgres:16` container with random credentials (never mounts the
   live volume).
3. Verifies that a wrong passphrase is rejected before any target changes, then restores
   the dump into the disposable container via `ops/restore.sh` and extracts media into a
   temporary directory.
4. Compares per-table row counts between live and restored databases, then verifies RLS
   tables/policies and migrations.
5. Writes `docs/evidence/restore-drill.json` and removes disposable resources and the
   temporary passphrase.

Latest drill (2026-12-25, `docs/evidence/restore-drill.json`): **PASSED** —
`backup_encrypted=true` (AES-256-CBC / PBKDF2-HMAC-SHA256, 200,000 iterations), integrity
SHA-256 verified before decrypt, wrong passphrase rejected before target changes, **55
RLS-enabled tables, 70 policies, migrations `001`–`007`**, matching source/restored counts
(organisations 2, users 1, farms 1, zones 2, readings 13,898, audit_logs 942,
conversations/messages/attachments 0 at drill time), and 50 media files / 245,760 bytes
restored. Offsite upload was disabled during the drill; no backup data left the host.

### 5.2 Manual restore

```bash
export TRUSTFARM_BACKUP_PASSPHRASE_FILE=/run/secrets/trustfarm-backup-pass
ops/restore.sh <backup-dir> \
  --target-container <explicit-postgres-container> \
  [--db-user postgres] [--db-name trustfarm] \
  [--media-dir <destination-dir>] [--create-db]
```

- Verifies `SHA256SUMS` before touching the target, decrypts only into a private temporary
  directory when encrypted and validates the manifest plaintext hashes; refuses
  unknown/missing target containers and refuses to restore into the live Compose `db`
  container unless `ALLOW_LIVE_RESTORE=1` is explicitly set after an approved change window.
- Creates the `tf_app` role if absent, optionally creates the database, restores with
  `pg_restore --clean --if-exists --no-owner --exit-on-error --single-transaction`, and
  prints row counts and RLS/policy counts.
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
- Verified locally by `communication_test.py` with a clean upload and EICAR test signature
  quarantine. Production still requires signature freshness/capacity monitoring and AV
  evasion/archive testing.

### 7.3 Notifications and push

- `PUSH_WORKER_ENABLED=true` starts the background delivery worker; `/ready` reports
  `push_worker`. Per-user notification preferences support categories, quiet hours
  (timezone + allow-critical), mute and in-app inbox read state.
- Device registry (`/api/v1/push/devices`, `/api/v1/push/config`,
  `/api/v1/platform/push/status`) supports web/android/ios tokens stored hashed, refresh,
  reassignment, revocation, per-user cap and invalid-token cleanup. Previews are sanitised
  and chat push payloads never include message text.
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

## 9. Security, secrets and dependency checks (latest executed)

Full raw evidence is in `docs/evidence/security_scan.txt`.

- Custom high-signal scan over 426 tracked/non-ignored files: 0 API-key/PEM/JWT-like hits;
  `.env` ignored and untracked; 0 tracked key/cert-like files; 0 client-side Gemini key
  values; 0 firmware source `setInsecure()` calls (README explains it is never used).
- gitleaks 8.30.1: directory scan 0 findings; git history scan 0 findings over 25 commits
  using `.gitleaks.toml`. The config has two narrow line-targeted allowlist regexes for
  confirmed historical documentation false positives (`005_auth_rls.sql` migration filename
  and monitoring wording); without it gitleaks reports those 3 generic-api-key false
  positives. No path-wide exemptions.
- bandit (9409 LOC): 17 Low (B110 best-effort `try/except/pass`, B105 deny-list/token
  blanking constants), **0 Medium, 0 High**.
- semgrep 1.136.0 (`p/security-audit`, 101 rules, 84 targets): 1 WARNING
  (`backend/app/push.py:379` P-256 key size — required by RFC 8291 Web Push, triaged) and
  3 TypeScript partial-parsing warnings; 0 high/critical findings.
- trivy 0.77.0 filesystem/lockfiles/config: 0 vulnerabilities in backend/ai_service/
  web/mobile lockfiles, 0 secrets, 4 LOW Dockerfile HEALTHCHECK notes (Compose supplies
  service healthchecks). Image scans found base-image OS package findings and are
  documented with counts in the evidence file; application Dockerfiles run non-root.
- `pip-audit`: resolved backend container freeze (51 packages) and requirement files both
  report **No known vulnerabilities found** after dependency remediation (FastAPI 0.168.4,
  starlette 1.11.2, anyio 4.16.0, h2 4.4.1, hpack 4.2.0, dnspython 2.9.2,
  python-dotenv 1.2.4, cryptography added via `requirements-notify.txt`).
- `npm audit --omit=dev` in `web/`: **0 vulnerabilities** after upgrading
  `react-router-dom` to `7.18.8` (earlier v6 line had 1 high + 1 moderate).
- Live HTTP headers: CSP includes `media-src 'self' blob:` and `worker-src 'self' blob:`;
  web Permissions-Policy `geolocation=(), microphone=(self), camera=(self), payment=(),
  usb=()`; backend sets matching defensive headers on GET `/health`. Built web bundle has
  0 `AIza`-pattern keys (2 `GEMINI_API_KEY` UI warning-copy occurrences only). Backend
  runs uid 10001; web runs uid 101; all host ports bind `127.0.0.1`; ClamAV has no host
  port.
- Platform suite (38/38), communication (7/7), IoT (18/18), unit (33/33), smoke (28/28
  twice) and load tests cover RLS/tenant isolation, RBAC, assistant guardrails/quotas,
  MQTT ACL/rotation/DLQ, chat/ClamAV/EICAR quarantine/push prefs/calls/WebSocket. These
  are engineering evidence, not a substitute for an independent penetration test, DAST or
  CI-enforced scanning; base-image OS CVEs require digest pinning/rebuild cadence.
- No secrets are committed; never paste `.env` contents or keys into tickets/chat/logs.

## 10. Verification quick reference and evidence index

| Check | Command | Latest result / evidence |
|---|---|---|
| Unit tests | `docker compose exec -T backend python - < tests/unit_test.py` | 33/33 OK — `docs/evidence/unit_test.txt` |
| Platform integration | `python3 tests/platform_test.py` | 38/38 — `docs/evidence/platform_test.txt` |
| Communication/ClamAV/push | `python3 tests/communication_test.py` | 7/7 — `docs/evidence/communication_test.txt` |
| IoT/MQTT | `python3 tests/iot_test.py` | 18/18 — `docs/evidence/iot_test.txt` |
| Smoke (twice) | `python3 tests/smoke_test.py` | 28/28 ×2 — `docs/evidence/smoke_test.txt` |
| Load (k6) | `K6_BIN=/path/to/k6 python3 tests/load_test.py` | Passed: 5,614 req, 93.54 req/s, 0% failed, p95 261.36 ms, 802 iterations, 65 readings ingested, DLQ 1→1 — `docs/evidence/load_test.txt` |
| Clean-DB migrations | `ops/clean_db_check.sh` (disposable postgres:16) | 55 tables/55 RLS/54 forced/70 policies, migrations 001–007, idempotent — `docs/evidence/clean_db_migration.txt` |
| Restore drill | `ops/restore_drill.sh` | Passed (encrypted, wrong passphrase rejected, rows/RLS/media match) — `docs/evidence/restore-drill.json` |
| Firmware compile | `cd firmware/esp32 && pio run` | SUCCESS (compile only; SHA-256 in evidence) — `docs/evidence/firmware_compile.txt` |
| Mobile analyze/tests | `cd mobile && flutter analyze && flutter test` | No issues; 27 tests passed — `docs/evidence/mobile_flutter.txt` |
| Browser/UI/a11y | Playwright Chromium/WebKit/Firefox desktop+mobile | 6 runs/132 routes, 0 errors/overflow/unnamed controls — `docs/evidence/browser_audit.txt` / `.json` |
| Security scan suite | gitleaks/trivy/bandit/semgrep/pip-audit/npm audit/custom scan | Recorded in `docs/evidence/security_scan.txt` |

Cleanup after tests:
`python3 -c "import sys; sys.path.insert(0, 'tests'); import harness; print(harness.cleanup_qa())"`.
It removes synthetic `qa_e2e_*`/`qa-e2e-*` organisations, users, devices and zones only;
never run destructive cleanup against real tenants.

## 11. Known gaps and external dependencies

- **Owner decisions** `TF-DEC-01`–`TF-DEC-41` remain open; no business/legal/commercial
  defaults were invented.
- **Production readiness** is not claimed: missing off-host encrypted backup destination/
  key custody, scheduling/monitoring, approved RPO/RTO and WAL/PITR; no CI-enforced
  SAST/DAST/image scanning or independent penetration test; base-image OS CVEs remain;
  SIEM/alerting, TLS certificates/reverse proxy, MQTT TLS listener, hardware/HIL validation,
  physical device/browser accessibility audit and approved load budgets (D33) remain open.
- **Live Gemini generation** waits on an owner-supplied server-side `GEMINI_API_KEY`.
- **Calls** need deployed external TURN/SFU for broad network reliability (currently mesh
  max 4, no SFU, no E2EE, no remote call media verification).
- **Push** providers await server-side VAPID/FCM/APNs credentials; live delivery is
  unverified and mobile has no native push SDK plugin.
- **Email/SMS delivery providers**, billing/payment provider, SSO/SCIM, custom roles,
  personal API tokens/webhooks, offline write sync, signed OTA/secure boot, tenant-granular
  restore/reconciliation, legacy migration importers, tariff/M&V, weather SLA, BYOK/KMS and
  PHI register (M40–M46) remain not implemented/blocked; see Part VII of
  `docs/TRUSTFARM_NEXT_PHASE.md`.
- **ClamAV** is locally verified (clean/EICAR/fail-closed); production signature freshness,
  capacity monitoring, archive/evasion testing and explicit `CLAMAV_ENABLED=false` unscanned
  behavior review remain operational tasks. If disabled, uploads are marked unscanned and
  must not be treated as clean.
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
docker compose exec backend python -c \
  "import urllib.request; print(urllib.request.urlopen('http://127.0.0.1:8000/ready').read().decode())"
```

- `/ready` returns error/503 if the database is not migrated, MQTT admin health (when
  enabled), ClamAV scanner (when enabled) or the push worker check fails. Check `migrate`
  logs, broker/ClamAV health and `.env` passwords. ClamAV first start can take time to
  download signatures; check `docker compose logs clamav`.
- Uploads fail closed if ClamAV is unreachable. Do not disable `CLAMAV_FAIL_CLOSED` in
  production; fix the scanner service instead. Quarantined uploads stay in the private
  quarantine volume and are never served.
- Settings shows `web/android/ios: not configured` until server-side VAPID/FCM/APNs
  credentials are configured; deliveries record `not_configured`. Never put provider
  private keys or service-account JSON in the repo or client code.
- Calls show a TURN-unconfigured warning when no public TURN is configured; configure TURN
  (prefer TURN REST ephemeral credentials) and ensure HTTPS/localhost secure context.
- If tests fail after a fault-injection run, check for leftover synthetic rows using
  `cleanup_qa()`; never fault-inject the seeded demo zones — use disposable QA zones.
- If restore fails on an encrypted backup, verify `TRUSTFARM_BACKUP_PASSPHRASE_FILE` is
  readable and matches the passphrase; a wrong passphrase is rejected before the target is
  modified. Plaintext backups recorded `encrypted=false` restore without a passphrase.
- Do not edit or delete `trustfarm_innova2026_mqttdata/dynamic-security.json` manually
  while the broker is running; use backend provisioning/rotation flows and back up first.
