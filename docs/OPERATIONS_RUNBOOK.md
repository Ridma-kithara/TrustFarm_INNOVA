# TrustFarm INNOVA — Operations Runbook

This runbook covers local/pilot operation of the Docker Compose stack, logical backups,
restore drills, migrations, transport/TLS, calling dependencies and verification.
It is engineering documentation, not a certified production operations manual.

**Authority and status**

- `docs/TRUSTFARM_NEXT_PHASE.md` is the authoritative specification and read-only for
  this delivery; its Part VI records the earlier implementation baseline. Later follow-on
  work (communication platform, AGRO UI, appearance/i18n, mobile expansion, operations
  scripts, firmware compile) is recorded in `README.md` and `docs/evidence/`.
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
| `ai_service` | `./ai_service` | `127.0.0.1:8001` | Trust/forecast/irrigation inference service |
| `backend` | `./backend` | `127.0.0.1:8000` | FastAPI modular monolith (REST + WebSocket, MQTT ingestion) |
| `web` | `./web` (Nginx) | `127.0.0.1:3000` | React SPA + `/api/` proxy + security headers |
| `migrate` | `./backend` one-shot | — | Runs `python -m app.migrate` with owner credentials before backend starts |

Persistent named volumes (never delete them to "fix" an application issue):

- `trustfarm_innova2026_pgdata` — PostgreSQL data
- `trustfarm_innova2026_mqttdata` — Mosquitto dynamic-security registry
- `trustfarm_innova2026_media` — chat/voice attachment files (`/var/lib/trustfarm/media`)

Optional `demo` profile services (`simulator`, `simulator_b`) are for local demonstrations
only and publish legacy shared-topic telemetry when `MQTT_ALLOW_LEGACY=true`.

## 2. Configure, start and upgrade

```bash
cp .env.example .env    # fill placeholders; never commit .env
docker compose up -d --build
docker compose ps
docker compose logs --tail=100 migrate backend web
curl -s http://localhost:8000/health
curl -s http://localhost:8000/ready
```

- Web workspace: <http://localhost:3000> (sign in with `ADMIN_EMAIL` / `ADMIN_PASSWORD`).
- Use a reverse proxy with HTTPS for any non-local deployment. Browser microphone/camera
  access (voice notes, calls) requires a secure context (`https://` or `localhost`).
- In production set at least `ENVIRONMENT=production`, `ENABLE_DOCS=false`,
  `MQTT_ALLOW_LEGACY=false`, strong unique `POSTGRES_PASSWORD`, `APP_DB_PASSWORD`,
  `JWT_SECRET` (≥32 chars), `ADMIN_PASSWORD` (≥12 chars), `MQTT_PASSWORD`,
  `MQTT_DYNSEC_PASSWORD`, and exact `CORS_ORIGINS`. Startup refuses weak/default secrets
  in production.
- Upgrades: back up first (section 4), then `docker compose build && docker compose up -d`.
  The one-shot `migrate` service applies new versioned SQL migrations idempotently using
  owner credentials; the runtime backend connects only as `tf_app` (no superuser/BYPASSRLS).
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

Run manually when needed:

```bash
docker compose run --rm --no-deps migrate
```

**Fresh clean-DB verification (latest executed evidence: `docs/evidence/clean_db_migration.txt`):**

- Disposable `postgres:16` attached only to the Compose network with random credentials;
  final `trustfarm_innova2026-backend:latest` migration image; removed on exit.
- Run 1 applied `001`–`006`; run 2 was idempotent (`Applied: []`).
- Resulting schema: **53 public tables, 53 with RLS enabled, 52 forced (all tenant tables;
  `schema_migrations` has RLS without FORCE), 68 policies**.
- `tf_app`: `rolsuper=f`, `rolbypassrls=f`, `rolcreatedb=f`, `rolcreaterole=f`, `rolcanlogin=t`.
- Empty-context `tf_app` queries returned 0 rows for organisations, users, farms, zones,
  conversations and messages.
- Seeded organisations `demo-farm,platform`; disposable backend `/health` 200; seeded admin
  login 200 with both memberships; fresh customer `/zones` returned `[]` (no demo data bleed).

The operator can repeat the check with any disposable PostgreSQL 16 instance; never point
a clean-DB test at the live volume. Live QA verification helpers live in `tests/harness.py`
(`cleanup_qa()` removes only `qa_e2e_*`/`qa-e2e-*` fixtures).

## 4. Backups

`ops/backup.sh` performs a **logical** backup of the live Compose database and media volume:

```bash
ops/backup.sh                       # writes backups/trustfarm-<UTC timestamp>/
ops/backup.sh /secure/path/backup   # custom destination
```

Output directory contains:

- `db.dump` — `pg_dump --format=custom --compress=6` (schema, RLS policies, grants, data)
- `media.tar.gz` — chat/voice attachment volume archive
- `SHA256SUMS` — checksums for both files
- `manifest.json` — UTC timestamp, git commit, byte sizes, SHA-256 digests, applied
  migrations, `contains_customer_data: true`

Important controls and limits:

- Backups contain **customer data and message attachments**; the default `backups/`
  directory is git-ignored (`umask 077` is set by the script). Restrict and protect copies.
- Backups are **not encrypted** and are **not uploaded off-host** by these scripts; there
  is no retention schedule/rotation automation, no backup monitoring and no WAL archiving
  or point-in-time recovery (PITR) configured.
- Target RPO/RTO, retention period, encryption/KMS and off-host storage are open owner
  decisions (`TF-DEC-21`, `TF-DEC-37`, `TF-DEC-40`). Until approved and implemented,
  treat RPO/RTO as **undefined** and do not claim production DR readiness.
- Keep a copy outside the primary host after encrypting it with owner-approved tooling
  and test the restore procedure before relying on it.

## 5. Restore and restore drills

### 5.1 Rehearsed drill (recommended default)

```bash
ops/restore_drill.sh              # deletes temporary backup/container/media on exit
ops/restore_drill.sh --keep-backup
```

`ops/restore_drill.sh`:

1. Runs `ops/backup.sh` into a temporary `backups/drill-*` directory.
2. Starts a disposable `postgres:16` container with random credentials (never mounts the
   live volume).
3. Restores the dump into that container via `ops/restore.sh` and extracts media into a
   temporary directory.
4. Compares per-table row counts between live and restored databases, then verifies RLS
   tables/policies and migrations.
5. Writes `docs/evidence/restore-drill.json` and removes disposable resources.

Latest drill (2026-12-24, `docs/evidence/restore-drill.json`): **PASSED** — 53 RLS-enabled
tables, 68 policies, migrations `001`–`006`, matching source/restored counts (organisations
3, users 3, farms 2, zones 3, readings 13,884, conversations 2, messages 11, attachments 4,
audit_logs 649) and 19 media files / 118,784 bytes restored.

### 5.2 Manual restore

```bash
ops/restore.sh <backup-dir> \
  --target-container <explicit-postgres-container> \
  [--db-user postgres] [--db-name trustfarm] \
  [--media-dir <destination-dir>] [--create-db]
```

- Verifies `SHA256SUMS` before touching the target, refuses unknown/missing target
  containers, and refuses to restore into the live Compose `db` container unless
  `ALLOW_LIVE_RESTORE=1` is explicitly set after an approved change window.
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

- Compose publishes all ports on `127.0.0.1` only. For multi-host or production access,
  put the web/API behind an HTTPS reverse proxy with approved TLS configuration and
  firewall; do not expose PostgreSQL/MQTT/ai_service directly.
- Mosquitto defaults to plaintext listener on `1883` for local development. Optional
  config fragments go in `mosquitto/conf.d/` (mounted read-only; see
  `mosquitto/conf.d/README.md`). **Never commit certificates or private keys** — mount
  them at runtime from deployment secrets. For broker TLS use port `8883`, set
  `MQTT_TLS=true` and `MQTT_TLS_CA` for the backend (and firmware), and update the
  firmware build/CA accordingly (`firmware/esp32/README.md`).
- Set `MQTT_ALLOW_LEGACY=false` in production so the legacy shared-topic bridge is off.
- Web security headers (CSP, Permissions-Policy, X-Frame-Options, nosniff, Referrer-Policy,
  COOP) are set in `web/security-headers.conf`; backend sets matching defensive headers.

## 7. Calling and media dependencies

- WebRTC calls are peer-to-peer **mesh**, capped at **4 participants** server-side
  (`CALL_MAX_PARTICIPANTS`, default 4). No managed TURN or SFU/MCU is included.
- Configure `WEBRTC_STUN_URLS` (comma-separated) and optionally `WEBRTC_TURN_URL`,
  `WEBRTC_TURN_USERNAME`, `WEBRTC_TURN_CREDENTIAL` in `.env`. They are served to
  authenticated clients via `/chat/ice-config`; TURN credentials are client-visible by
  design, so use short-lived credentials from an approved TURN provider.
- Without STUN/TURN, calls work only on friendly/LAN paths and can fail across NATs or
  restrictive enterprise networks. There is **no E2EE** claim and no working production
  call/group-call verification against an external TURN/SFU provider.
- Attachment uploads are validated by MIME allowlist, magic bytes, extension mapping,
  size limit (default 10 MiB) and authenticated participant-checked download; SHA-256
  checksums are stored. There is **no malware/virus scanning integration**, so uploaded
  files must not be treated as scanned.
- Push notifications (FCM/APNs/Web Push), email/SMS delivery providers, and the
  transactional outbox workers are not implemented.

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

- Secret scan over tracked + non-ignored untracked files (`docs/evidence/security_scan.txt`):
  no high-signal API keys, PEM private keys, literals or tracked `.env`/keys/certs;
  `.env` remains ignored; no firmware `setInsecure()` or client-side Gemini key value.
- `npm audit --omit=dev` in `web/`: **0 vulnerabilities** after upgrading
  `react-router-dom` from `6.30.6` to `7.18.8` (the v6 line had one high and one moderate
  advisory; build and browser audit were re-run after the upgrade).
- HTTP header check on web and backend: CSP includes `media-src 'self' blob:`;
  Permissions-Policy is `geolocation=(), microphone=(self), camera=(self), payment=(), usb=()`
  on web and `geolocation=(), microphone=(self), camera=(self)` on backend.
- Platform suite (`platform_test.py` 38/38), communication suite (`communication_test.py`
  6/6), IoT suite (`iot_test.py` 18/18), unit tests (23/23) and smoke test (28/28 twice)
  cover RLS/tenant isolation, RBAC, assistant guardrails/quotas, MQTT ACL/rotation/DLQ,
  chat/media/calls/WebSocket. These are engineering evidence, not a substitute for an
  independent penetration test or DAST/SAST/image scan (not installed/run here).
- No secrets are committed; never paste `.env` contents or keys into tickets/chat/logs.

## 10. Verification quick reference and evidence index

| Check | Command | Latest result / evidence |
|---|---|---|
| Unit tests | `docker compose exec -T backend python - < tests/unit_test.py` | 23/23 OK — `docs/evidence/unit_test.txt` |
| Platform integration | `python3 tests/platform_test.py` | 38/38 — `docs/evidence/platform_test.txt` |
| Communication | `python3 tests/communication_test.py` | 6/6 — `docs/evidence/communication_test.txt` |
| IoT/MQTT | `python3 tests/iot_test.py` | 18/18 — `docs/evidence/iot_test.txt` |
| Smoke (twice) | `python3 tests/smoke_test.py` | 28/28 ×2 — `docs/evidence/smoke_test.txt` |
| Load (k6) | `K6_BIN=/path/to/k6 python3 tests/load_test.py` | Passed: 5,936 req, 98.6 req/s, 0% failed, p95 245.79 ms, 848 iterations, 65 readings ingested, DLQ 1→1 — `docs/evidence/load_test.txt` |
| Clean-DB migrations | disposable postgres:16 + migrate service | 53 tables/53 RLS/52 forced/68 policies, idempotent — `docs/evidence/clean_db_migration.txt` |
| Restore drill | `ops/restore_drill.sh` | Passed — `docs/evidence/restore-drill.json` |
| Firmware compile | `cd firmware/esp32 && pio run` | SUCCESS (compile only) — `docs/evidence/firmware_compile.txt` |
| Mobile analyze/tests | `cd mobile && flutter analyze && flutter test` | No issues; 21 tests passed — `docs/evidence/mobile_flutter.txt` |
| Browser/UI/a11y | Playwright Chromium/WebKit/Firefox desktop+mobile | See `docs/evidence/browser_audit.txt` / `.json` |
| Secret/dependency scan | scan script + `npm audit --omit=dev` | No secret hits; 0 npm vulnerabilities — `docs/evidence/security_scan.txt` |

Cleanup after tests: `python3 -c "import sys; sys.path.insert(0, 'tests'); import harness; print(harness.cleanup_qa())"`.
It removes synthetic `qa_e2e_*`/`qa-e2e-*` organisations, users, devices and zones only;
never run destructive cleanup against real tenants.

## 11. Known gaps and external dependencies

- **Owner decisions** `TF-DEC-01`–`TF-DEC-41` remain open; no business/legal/commercial
  defaults were invented.
- **Production readiness** is not claimed: missing encrypted off-host backups/PITR and
  approved RPO/RTO, CI scanning/SAST/DAST/pen-test, SIEM/alerting, TLS certificates and
  reverse proxy, MQTT TLS listener, hardware/HIL validation, physical device/browser
  accessibility audit and approved load budgets (D33).
- **Live Gemini generation** waits on an owner-supplied server-side `GEMINI_API_KEY`.
- **Calls** need external TURN/SFU for broad network reliability (mesh max 4, no E2EE).
- **Uploads** have no malware scanning; email/SMS/push delivery absent.
- **Firmware** compiles for `esp32dev` (PlatformIO 6.2.0) but was not flashed or tested on
  hardware; no sensors/HIL were available.
- **Mobile** Flutter app was statically analyzed and tested with mocked HTTP/secure
  storage; no Android/iOS device/emulator or physical iPhone/iPad run was possible.
  App-store packaging/signing was not performed.
- **Browser matrix** was exercised with Playwright Chromium/WebKit/Firefox on desktop and
  mobile viewports, not physical handset browsers or assistive technology.

## 12. Troubleshooting

```bash
docker compose ps
docker compose logs -f backend
docker compose exec db psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c \
  "SELECT version, applied_at FROM schema_migrations ORDER BY version;"
docker compose exec backend python -c \
  "import urllib.request; print(urllib.request.urlopen('http://127.0.0.1:8000/ready').read().decode())"
```

- `/ready` returns 503 if the database is not migrated or (when MQTT enabled) the broker
  admin health check fails. Check `migrate` logs, MQTT health and `.env` passwords.
- If tests fail after a fault-injection run, check for leftover synthetic rows using
  `cleanup_qa()`; never fault-inject the seeded demo zones — use disposable QA zones.
- Do not edit or delete `trustfarm_innova2026_mqttdata/dynamic-security.json` manually
  while the broker is running; use backend provisioning/rotation flows and back up first.
