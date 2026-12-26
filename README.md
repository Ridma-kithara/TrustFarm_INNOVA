# TrustFarm INNOVA — trust-gated farm intelligence

Multi-tenant farm operations platform built from the authoritative specification in
[`docs/TRUSTFARM_NEXT_PHASE.md`](docs/TRUSTFARM_NEXT_PHASE.md). It covers validated IoT
telemetry, explainable trust scoring, advisory-only irrigation and energy guidance, a
role-aware unified workspace, a tenant-isolated team communication platform (chat,
scanned attachments/voice notes, WebRTC call signalling with optional TURN REST
credentials), platform administration, notification preferences and push delivery
infrastructure, a server-side Gemini Developer API assistant adapter (**AGRO**) with
deterministic fallback, a Flutter field client, and honest trust/freshness indicators.

The assistant is **advisory only**. Nothing in this repository switches pumps, valves,
dosers or any physical equipment, and no actuation API or MQTT topic exists.

> **Scope note:** Parts I–VI of `docs/TRUSTFARM_NEXT_PHASE.md` are preserved as the
> historical audit/planning and earlier-delivery record. **Part VII** (25 December 2026)
> records the follow-on delivery (push/ClamAV/TURN-SFU, encrypted backups, security scans,
> mobile parity, email/SMS, billing, SSO/SCIM, API tokens/webhooks, offline sync, signed
> OTA, tenant restore, weather, tariff/M&V, BYOK, M40–M46). **Part VIII** (26 December
> 2026) is the authoritative independent final security/reliability audit record
> (authenticated backup v2 + migration, healthchecks/observability, lifecycle revocation,
> CI security gate + expiring narrow exceptions, residual CVEs and blockers) and
> supersedes Part VII where counts/status differ. Current evidence is under
> [`docs/evidence/`](docs/evidence/) and operational procedures in
> [`docs/OPERATIONS_RUNBOOK.md`](docs/OPERATIONS_RUNBOOK.md).

## Architecture

```
ESP32 node (tf/v1, per-device MQTT credentials)
   │ publish telemetry / status
   ▼
Mosquitto 2 + Dynamic Security plugin (per-device client id, role and topic ACLs)
   │ tf/v1/devices/<UID>/telemetry
   ▼
backend (FastAPI modular monolith) ──HTTP──▶ ai_service (FastAPI + scikit-learn)
   │   ├── PostgreSQL 16 (RLS + FORCE RLS; runtime role tf_app, migrations as owner)
   │   ├── ClamAV daemon (INSTREAM malware scan + quarantine volume, fail-closed)
   │   ├── Push worker (Web Push / FCM HTTP v1 / APNs adapters; unconfigured by default)
   │   ├── Gemini Developer API via google-genai (server-side only, optional)
   │   └── REST /api/v1 (+ /v1 and legacy root aliases)
   ▼
web (React 18 + TypeScript + Vite + Three.js, served by non-root nginx on :3000)
```

| Folder | Purpose |
|---|---|
| `backend/` | Auth/sessions/MFA, RBAC, multi-tenant API, MQTT ingestion, trust pipeline, alerts, tasks, work orders, chat/media/WebSocket/WebRTC signalling, ClamAV scanning/quarantine, notifications/push worker, assistant, exports, audit, platform operations, SQL migrations |
| `backend/app/migrations/` | Versioned owner-run SQL migrations `001_platform.sql` … `007_security_push_calls.sql` |
| `ai_service/` | Trust engine, forecast, irrigation-need model and explanations (FastAPI + scikit-learn) |
| `web/` | Unified role-aware workspace: React 18, TypeScript, React Router 7, Vite, Framer Motion, lucide-react, lazy Three.js 3D farm twin, custom SVG charts; Adaptive Dark/Light/System theme, EN/සිංහල UI (Tamil scaffold), Liquid Glass surfaces, WhatsApp-style chat with scanned attachment status, push/notification settings and AGRO assistant |
| `mobile/` | Flutter field client: 3D twin, telemetry/analytics, chat groups/replies/edits/reactions/star/pin and call lifecycle/history, AGRO threads/messages, alerts, notifications inbox, tasks/work orders, notification prefs + push device registry (manual provider token), Dark/Light/System theme + EN/Sinhala + Liquid Glass (see `mobile/README.md`) |
| `firmware/esp32/` | ESP32 field-node source for the `tf/v1` device protocol; compiled with PlatformIO, not flashed/HIL-tested (see `firmware/esp32/README.md`) |
| `mosquitto/` | Hardened broker config, Dynamic Security bootstrap and optional TLS fragment directory (`conf.d/`, no certs committed) |
| `ops/` | Authenticated logical backup (`backup.sh` + `backup_crypto.py` TFBK2 AES-256-CBC + independent HMAC-SHA256, encrypted manifest), guarded verified restore (`restore.sh`), non-destructive legacy migration (`migrate_backup.sh`), disposable authenticated restore drill (`restore_drill.sh`), backup/readiness/disk healthchecks (`backup_healthcheck.py`, `healthcheck.sh`), clean-database migration check (`clean_db_check.sh`), authorized security gate (`security_gate.py`, `security_gate.sh`, expiring `security_exceptions.json`) and pinned/flattened base images (`ops/images/`) |
| `tools/` | Simulator supporting both provisioned per-device mode and the demo-profile legacy bridge |
| `tests/` | Unit, integration, communication, IoT/MQTT, smoke, WebSocket probe, push probe, load, backup crypto/healthcheck and security-gate tests |
| `db/init.sql` | Legacy bootstrap schema and demo farm/zones for first container start; backend migrations extend and harden it |
| `docs/` | Authoritative specification (Parts I–VI historical, Parts VII–VIII addenda), operations runbook and verification evidence |
| `.github/workflows/security.yml` | CI security/regression gate: policy/backup/healthcheck/gate tests, Gitleaks directory + full-history scan, Trivy/Bandit/Semgrep/pip-audit/npm audit via a narrow expiring exception register, and Compose integration/migration/restore-drill job |

## Quick start (Docker)

Requirements: Docker Desktop/Engine with Compose v2. Ports `3000` (web), `8000` (API),
`8001` (AI service), `5432` (PostgreSQL) and `1883` (MQTT) are published on `127.0.0.1`.
ClamAV (`clamav/clamav:stable`) is a private Compose service with no published host port
and downloads signatures on first start.

```bash
cp .env.example .env
# Edit .env and replace every placeholder. For production, use strong non-default
# values for POSTGRES_PASSWORD, APP_DB_PASSWORD, JWT_SECRET (>= 32 chars),
# ADMIN_PASSWORD (>= 12 chars), MQTT_DYNSEC_PASSWORD (>= 12 chars), MQTT_PASSWORD,
# and set ENVIRONMENT=production, ENABLE_DOCS=false, MQTT_ALLOW_LEGACY=false.
docker compose up -d --build
docker compose ps
curl -s http://localhost:8000/health
curl -s http://localhost:8000/ready
```

- Web workspace: <http://localhost:3000> — sign in with `ADMIN_EMAIL` / `ADMIN_PASSWORD`.
- API docs (when `ENABLE_DOCS=true`): <http://localhost:8000/docs>.
- Fresh image builds use pinned base-image digests and flattened single-layer runtime
  filesystems (DB/Mosquitto/ClamAV wrappers under `ops/images/`, backend/migrate uid 10001,
  ai_service uid 10002, nginx non-root uid 101, tools uid 10001). Locally built images are
  reused; existing `trustfarm_innova2026-*` volumes are preserved on upgrade.
- `ai_service/models/*.joblib` is git-ignored and not committed. In a fresh checkout (or
  CI) train synthetic models before starting the stack:
  `docker run --rm --user "$(id -u):$(id -g)" -v "$PWD/ai_service/models:/app/models" trustfarm_innova2026-ai_service:latest python /app/train.py`
  (see `ai_service/README.md` / `README.md`). Without model files, `ai_service` `/health`
  fails and backend cannot start.
- The seeded administrator is a member of the `platform` organisation (`platform_owner`)
  and the `demo-farm` customer organisation (`owner`). Login defaults to the customer
  workspace; use the workspace switcher in the top bar to move to the platform workspace.
- On first start PostgreSQL runs `db/init.sql` (legacy tables + demo farm). The one-shot
  `migrate` service runs `python -m app.migrate` using `MIGRATION_DATABASE_URL` (owner
  login) before backend starts. Migrations `001`–`007` are idempotent, preserve existing
  legacy data, apply RLS/`FORCE ROW LEVEL SECURITY` and create the least-privilege runtime
  role `tf_app` (`NOSUPERUSER`, `NOBYPASSRLS`). The API then runs with `DATABASE_URL` as
  `tf_app`, so PostgreSQL RLS and server-side policies both enforce tenant isolation.
- `/health` is liveness; `/ready` reports database, MQTT broker/client, ClamAV
  reachability + signature freshness, quarantine/media disk capacity and push worker
  running/staleness; `/metrics` exposes request/error/latency, DB pool, push worker, MQTT,
  WebSocket and storage/scanner gauges without secrets or tenant identifiers.
  `ops/healthcheck.sh` and `ops/backup_healthcheck.py` provide cron/monitoring checks
  (readiness + backup freshness/integrity/authentication + disk thresholds).
- Existing Docker volumes (`trustfarm_innova2026_pgdata`, `trustfarm_innova2026_mqttdata`,
  `trustfarm_innova2026_media`, `trustfarm_innova2026_quarantine`,
  `trustfarm_innova2026_clamavdata`) are reused; do not delete volumes or reset the
  database unless you intend to destroy data.
- Push providers (VAPID/FCM/APNs) and live Gemini are disabled/unconfigured until
  server-side credentials are supplied; no credentials are required for local fallback.

### Demo simulators

The default `docker compose up -d` starts `db`, `mqtt`, `clamav`, `ai_service`, `backend`
and `web`. Simulators are under the optional `demo` profile.

**Provisioned per-device mode (recommended; exercises the real `tf/v1` path):**

1. Create or use a customer workspace with a farm and zone.
2. Register a device serial in platform inventory (`POST /platform/devices` or the
   platform **Devices** page), create a provisioning token (`POST /provisioning/tokens`),
   and claim it (`POST /provisioning/claim`). The claim returns the per-device MQTT
   username, password, client ID (`device:<UID>`) and topic
   `tf/v1/devices/<UID>/telemetry`.
3. Run the simulator:

```bash
docker compose --profile demo run --rm simulator --host mqtt \
  --uid <SERIAL_UID> --username <DEVICE_MQTT_USERNAME> \
  --password <DEVICE_MQTT_PASSWORD> --interval 5
```

**Legacy shared-topic bridge (demo only):** requires `MQTT_ALLOW_LEGACY=true` (default for
local development) and the shared `MQTT_USER`/`MQTT_PASSWORD` values from `.env`:

```bash
docker compose --profile demo up -d simulator simulator_b
```

In interactive use, type `n` normal, `s` stuck sensor, `j` spike, `d` drift, `b` low battery
or `q` quit. Fault modes should be exercised on a disposable QA zone, not on the seeded demo
zones, because the anomaly model resamples recent history. Never enable `MQTT_ALLOW_LEGACY`
in production.

## What is implemented

### Identity, tenancy and security

- Email/password login with Argon2 hashing, short-lived JWT access tokens, rotating refresh
  tokens with reuse detection, session revocation on logout/password change, login lockout,
  rate limiting, optional TOTP MFA (enroll/verify/disable) and workspace selection
  (`org_id` or `X-Org-Id`) validated against active memberships.
- Roles: `platform_owner`, `platform_admin`, `support_agent`, `technician` (platform);
  `owner`, `admin`, `farm_manager`, `field_employee`, `viewer`, `guest_consultant`
  (customer). Customer members can be farm-scoped; server-side permission checks and
  `farm_assignments` enforce access.
- PostgreSQL Row Level Security enabled on all **55 public tables** (54 tenant/infrastructure
  tables with `FORCE ROW LEVEL SECURITY`; `schema_migrations` has RLS without FORCE) with
  **70 policies** in the verified schema (migrations `001`–`007`), and transaction-local
  context `app.current_org_id`, `app.current_user_id`, `app.is_platform`. Runtime role
  `tf_app` cannot bypass RLS (`rolsuper=false`, `rolbypassrls=false`).
- Append-only `audit_logs` (the runtime role has no `UPDATE`/`DELETE`/`TRUNCATE` grant and
  a trigger blocks modification). Platform staff can obtain audited, time-bound service
  grants rather than unrestricted cross-tenant access.
- Invitations with single-use hashed tokens and explicit role/farm scope; last-owner
  protection; password reset tokens stored hashed with session revocation (email delivery
  is an external dependency; tokens are never returned by the API).
- Container hardening: final images are flattened single-layer filesystems built from
  pinned base digests with runtime pip removed; backend/migrate/tools run as non-root uid
  `10001`, ai_service as uid `10002`, web nginx runs as non-root user `nginx` (uid 101) on
  port 8080 published only on `127.0.0.1:3000`, ClamAV has no host port, and the DB image
  replaces the vulnerable gosu binary with a `setpriv` privilege-drop wrapper. Security
  scans are enforced by `ops/security_gate.sh` against narrow expiring exceptions
  (see `docs/evidence/security_scan.txt`).
- Multi-tenant lifecycle revocation: suspending/revoking a member or removing them revokes
  sessions and wipes push device token/encryption material; org suspension/closure request
  revokes sessions, service grants and push devices and cancels queued push deliveries;
  closing orgs refuse new invitations/acceptance; complete closure revokes remaining
  grants/push devices. All lifecycle actions are audited; data/audit retention policy and
  tenant-granular restore/erasure remain open owner decisions (no retention policy is
  invented).
- Runtime observability/monitoring: `/ready` reports database, MQTT broker/client, ClamAV
  reachability + signature freshness, quarantine/media capacity and push worker
  running/staleness; `/metrics` exposes request/error/latency, DB pool, push worker, MQTT,
  WebSocket and storage/scanner gauges without secrets/tenant identifiers;
  `ops/healthcheck.sh` and `ops/backup_healthcheck.py` support monitored cron checks. No
  external Prometheus/Grafana/SIEM/paging integration is deployed yet.

### IoT and telemetry

- Mosquitto Dynamic Security plugin managed by the backend: shared ingestion account, plus
  per-device MQTT username/password, pinned `clientId` (`device:<UID>`) and topic ACLs
  restricted to that device's `telemetry`/`status`/`events` topics with all subscriptions
  denied for devices. Credential rotation and revocation remove old broker access.
- `tf/v1` payload validation: `schema_version`, monotonic `sequence`, bounded numeric
  measurements, payload size and per-device rate limits. Device timestamps are never
  trusted as event time: server receive time is authoritative, and clock skew or future
  timestamps are flagged in trust results.
- Deduplication, dead-letter capture for malformed/unknown/rejected telemetry, and a
  platform-only operator replay endpoint (`POST /platform/dead-letters/{id}/replay`) that
  re-validates the payload end to end and audits the outcome. Tenant-less/unknown-device
  entries cannot be replayed automatically.
- Trust result levels (`Green`/`Amber`/`Red`) include flags, score and engine version;
  irrigation advice is advisory and pauses on Red/untrusted readings. Energy guidance is
  advisory. There is **no** equipment actuation path.

### Unified workspace (web)

One role-aware workspace at `/app` with real URLs, route guards, context switching and
consistent loading/empty/error/offline states. Sidebar/bottom navigation adapts to
permissions; a command palette (`Ctrl/Cmd+K`), notification inbox, global search/filter/
sort/pagination, confirmation dialogs for destructive actions, and a mobile bottom dock
are included.

| Route | Purpose |
|---|---|
| `/` | Public landing page |
| `/login`, `/accept-invitation`, `/reset-password` | Authentication and onboarding |
| `/app` | Role-aware overview (customer field overview or platform fleet overview) |
| `/app/farms`, `/app/field`, `/app/alerts` | Farms/zones, live field monitor, alert lifecycle |
| `/app/tasks`, `/app/work-orders` | Field tasks and support work orders |
| `/app/devices` | Customer devices and provisioning, or platform device inventory |
| `/app/crops`, `/app/reports`, `/app/chat` | Crop cycles/inventory/equipment, reports/exports, team chat |
| `/app/assistant`, `/app/models` | Farm assistant and assistant model/usage configuration |
| `/app/people`, `/app/audit` | Members/invitations/farm scope and audit trail |
| `/app/customers`, `/app/fleet`, `/app/dead-letters`, `/app/grants` | Platform customer lifecycle, fleet health, dead letters, service grants |
| `/app/support`, `/app/settings` | Support tickets, profile/appearance/security/notifications/push settings |

UI engineering: custom CSS design system ("Liquid Glass" panels over dark/light surfaces;
fonts: Manrope and Fraunces variable via `@fontsource-variable`), app-wide **Dark / Light /
System** appearance and **English / සිංහල** selectors in the topbar, sidebar, landing and
auth screens (Tamil is scaffolded in `i18n.tsx` as disabled/"soon" pending translations),
`tf.theme` / `tf.lang` synced across tabs with `<html data-theme>`/`lang` updates and
Sinhala font fallbacks, high-contrast option, responsive layouts from 360 px phones to
desktop, touch targets ≥ 44 px on coarse pointers, keyboard navigation and visible focus,
semantic landmarks/tables, loading/empty/error/skeleton states, a lazy-loaded Three.js 3D
farm twin with a 2D fallback and WebGL guard, and `prefers-reduced-motion` handling. Real
data is always used; no fake live values are shown. Nginx serves CSP (`media-src 'self'
blob:`, `worker-src 'self' blob:`), `Permissions-Policy: geolocation=(), microphone=(self),
camera=(self), payment=(), usb=()`, `X-Frame-Options`, nosniff, Referrer-Policy and COOP
headers; backend sets matching defensive headers.

### Communication platform (web chat, scanned media, calls, notifications)

- LinkedIn-style team messaging rebuilt as a WhatsApp-style workspace on `/app/chat`:
  direct, group and farm conversations with participant management; contacts minimised to
  active organisation members (no emails exposed); unread counts, last-message previews,
  archive/delete, idempotent send via `client_msg_id`, replies, edits, soft deletion,
  forward, search, starred messages, pinning, reactions (allowlisted emoji), read receipts
  and per-conversation read state.
- Attachments upload raw binary to backend (`POST /conversations/{id}/attachments`),
  MIME allowlist + magic-byte validation + safe extension mapping + 10 MiB default limit,
  SHA-256 checksum, private `media_data` volume and authenticated participant-checked
  download. Voice notes are recorded in-browser (`MediaRecorder`) and sent as validated
  audio attachments; images, PDF/CSV/TXT/ZIP and short video are supported.
- **Malware scanning (ClamAV) is enabled by default** as a private Compose service
  (`clamav/clamav:stable`, `CLAMAV_ENABLED=true`). Uploads are scanned via clamd INSTREAM
  before being written to the served media volume; the backend is **fail-closed**
  (`CLAMAV_FAIL_CLOSED=true`) so scanner errors reject uploads. Malicious uploads (verified
  with the EICAR test signature in `communication_test.py`) are quarantined in the private
  `quarantine` volume with metadata in `upload_quarantine`, never served, and downloads of
  non-clean attachments are blocked (`CLAMAV_REQUIRE_CLEAN_DOWNLOAD=true`). Scan states
  (`clean`, `quarantined`, `error`, `unscanned`) and engine metadata are exposed to
  participants; if the scanner is explicitly disabled, files are marked `unscanned` and
  the UI states they have not been malware-scanned. Unscanned files are never treated as
  clean. Signature status/freshness (`CLAMAV_SIGNATURE_MAX_AGE_HOURS`, default 72 h) and
  quarantine capacity/free-space limits (`QUARANTINE_MIN_FREE_MB`,
  `QUARANTINE_MAX_BYTES`) are exposed on `/ready`/`/metrics`; malware detected when
  quarantine storage is unavailable/over capacity fails closed with HTTP 503 and an audit
  event instead of silently dropping or storing the file.
- Real-time WebSocket `/ws/chat` (bearer token + organisation in first auth frame; invalid
  auth closes socket) with presence, typing indicators, live message delivery and call
  signalling. PostgreSQL RLS + participant/farm permission checks enforced on every REST
  and WebSocket action.
- WebRTC calls: call start/incoming/accept/decline/end lifecycle and history via REST,
  SDP/ICE relayed only between call participants over authenticated WebSocket. Peer-to-peer
  mesh is capped at **4 participants** server-side (`CALL_MAX_PARTICIPANTS`). ICE servers
  come from optional `WEBRTC_STUN_URLS` / `WEBRTC_TURN_*` env via `/chat/ice-config`; TURN
  supports static credentials or preferred **short-lived TURN REST ephemeral credentials**
  when `WEBRTC_TURN_SHARED_SECRET` is set (coturn `--use-auth-secret`, TTL configurable).
  No public STUN/TURN is assumed by default, no SFU is deployed (the API reports SFU
  unconfigured honestly), and there is **no E2EE**. Calls need HTTPS/localhost secure
  context and may fail across NATs without TURN; remote call media was not verified here.
- Notification preferences and push delivery infrastructure: per-user categories
  (alerts/tasks/work orders/chat), quiet hours with timezone and `allow_critical`, mute,
  in-app inbox read state, and a tenant-scoped push device registry (`push_devices`) for
  `web`, `android` and `ios`. Device tokens are stored hashed (raw tokens never returned
  or logged), can be refreshed/reassigned/revoked, and are capped per user
  (`PUSH_MAX_DEVICES_PER_USER`). A background worker deduplicates deliveries, applies
  retry/backoff (`PUSH_MAX_ATTEMPTS`, `PUSH_RETRY_BASE_SECONDS`), prunes invalid tokens,
  records worker liveness/staleness/error counters for `/ready`/`/metrics`, and records
  `not_configured` when a provider has no credentials. Suspending/revoking members or
  suspending/closing organisations cancels queued deliveries with explicit reasons and
  wipes/revokes device token material immediately. Delivery paths implemented:
  **Web Push** (RFC 8291 `aes128gcm` via `cryptography` + VAPID JWT via `httpx`),
  **FCM HTTP v1** (service-account JWT/OAuth) and **APNs token auth** (`.p8` JWT). Push
  previews are sanitised and chat push payloads never include message text. Providers stay
  disabled/unconfigured until server-side VAPID/FCM/APNs credentials are supplied; live
  push delivery has not been verified in this environment. Admin platform push status is
  available at `GET /platform/push/status`; web settings expose the real provider status
  and a disabled browser registration button when unconfigured.

### AGRO — Farm Assistant (Gemini Developer API adapter)

- Server-side only integration using the official `google-genai` SDK
  (`GEMINI_API_KEY`, optional `GEMINI_MODEL`; when the model is blank, an available Gemini
  generating model is discovered from the API on first use). The key is never returned to
  clients or written to logs.
- Farm-context grounding uses only the actor's authorised farms/zones/readings/trust/advice;
  cross-tenant scope is rejected. Streaming SSE responses, conversation history/threads,
  archive/delete, usage reporting, per-user/per-org quotas, bounded timeouts/retries, model
  availability listing and owner feedback are implemented.
- Safety guardrails refuse actuation, dosing-prescription, pesticide/fertiliser dosing and
  prompt-injection attempts, include a visible advisory-only notice and data timestamp, and
  avoid inventing live values.
- Disabled by default (`ASSISTANT_ENABLED_DEFAULT=false` and subscription entitlement
  `assistant_enabled=false`). When disabled/unconfigured or on provider error/rate limit,
  the deterministic farm-context fallback answers from validated authorised data, with
  explicit provider/mode details shown in the UI.
- Web `/app/assistant` ("AGRO — Adaptive Guidance & Rural Operations") and mobile
  `AgroScreen` expose threads, new conversations, streaming/fallback replies, citations,
  advisory-only notice, provider/mode details and feedback where supported. The live
  Gemini path has not been verified without an owner-supplied key.

### Mobile and firmware

- `mobile/`: expanded Flutter field client with secure token storage, refresh-token
  rotation/retry, optional MFA code, read-only last-known offline cache, 3D twin,
  telemetry/analytics, **Chat** (DM/group/farm conversations, group participant management,
  history, send, read marking, replies, edits, delete, reactions, star/pin, call
  lifecycle/history and ICE status; attachment metadata/scan state displayed), **AGRO**
  threads/messages with citations/fallback badge and advisory notice, alert
  **Acknowledge/Resolve**, **Field** tab (notifications inbox, task create/status/update,
  work-order create/status), notification preferences/categories/quiet hours and push
  device registry with manual provider-token entry, and persisted **Dark / Light / System** +
  **EN/සිංහල** controls backed by a dynamic semantic palette. Bottom bar exposes
  Overview, Twin, Chat, AGRO, Alerts, Profile and Field (Analytics remains reachable from
  dashboard metric cards/desktop rail). See [`mobile/README.md`](mobile/README.md) for exact
  scope and limitations (no native attachment upload/voice recording playback/WebRTC
  media/FCM/APNs plugins in this build and no physical-device run).
- `firmware/esp32/`: source updated for `tf/v1` per-device credentials, monotonic
  NVS-backed sequence numbers, receive-side-authoritative timestamps, bounded offline ring
  buffer/LWT status and optional TLS with root CA verification; no actuation code.
  **Clean-compiled successfully for `esp32dev` with PlatformIO** (RAM 16.0%, Flash 77.8%,
  `firmware.bin` 1,032,320 bytes, SHA-256 `e704ac796aa20f88569738d64fefa2f0378764d8018c5fe692ed88455c74b517`);
  **not flashed and not HIL/hardware-tested**. See [`firmware/esp32/README.md`](firmware/esp32/README.md)
  and `docs/evidence/firmware_compile.txt`.

### Operations tooling

- `ops/backup.sh` takes a logical backup (`pg_dump` custom format + gzipped media archive)
  and writes an **authenticated v2 envelope** (`ops/backup_crypto.py`, TFBK2): magic +
  canonical JSON header + OpenSSL salted AES-256-CBC ciphertext + independent
  HMAC-SHA256 tag (encrypt-then-MAC, PBKDF2-HMAC-SHA256, 600,000 iterations default,
  bounded 100k–2M, fresh random salt per file; domain-separated MAC key). The manifest is
  also encrypted (`manifest.json.enc`); payload and manifest files are written atomically
  with `0600` and plaintext staging is removed. The HMAC is verified in constant time
  **before** decryption so wrong passphrases or tampered/truncated files fail closed. Set
  `TRUSTFARM_BACKUP_PASSPHRASE_FILE` (preferred, mode `0600`, min 16 chars) or
  `TRUSTFARM_BACKUP_PASSPHRASE`; without one the script warns and writes legacy plaintext
  (`encrypted=false`), or refuses when `TRUSTFARM_BACKUP_REQUIRE_ENCRYPTION=1`. Optional
  `TRUSTFARM_BACKUP_RETENTION_DAYS` prunes old local backup directories, and an opt-in
  `TRUSTFARM_BACKUP_OFFSITE_CMD` hook is available but **not configured/executed** (no
  network upload by default).
- Legacy v1 backups (plaintext manifest + unkeyed SHA-256 checksums, optionally bare
  AES-256-CBC payloads) remain restorable with an explicit warning; `ops/migrate_backup.sh
  <legacy-dir> <new-dir>` produces an authenticated v2 copy non-destructively (original
  preserved byte-for-byte), and `TRUSTFARM_STRICT_BACKUP_FORMAT=1` refuses legacy backups
  before any target change.
- `ops/restore.sh` verifies outer `SHA256SUMS`, authenticates the encrypted manifest and
  both envelopes (constant-time HMAC) before target changes, decrypts only into a private
  temporary directory, validates plaintext hashes/sizes, targets an explicit PostgreSQL
  container, refuses the live Compose database unless `ALLOW_LIVE_RESTORE=1`, restores in a
  single transaction, stages media extraction separately and checks RLS/policies. A failed
  or interrupted restore rolls back the DB and leaves media untouched.
- `ops/restore_drill.sh` rehearses an authenticated encrypted v2 backup + restore into a
  disposable `postgres:16` container: wrong-passphrase rejection before target changes,
  7 adversarial tamper/truncation/missing-file/header cases, legacy compatibility + strict
  refusal + non-destructive migration, interrupted-restore rollback, row/RLS/policy/
  migration/media hash comparison. Latest drill (2026-12-26T03:20:40Z) **passed**: 55
  RLS-enabled tables, 70 policies, migrations `001`–`007`, matching source/restored counts
  (organisations 2, users 1, farms 1, zones 2, readings 13,900, audit_logs 1,009;
  conversations/messages/attachments 0 at drill time), media 53 files / 258,048 bytes,
  offsite disabled. See [`docs/OPERATIONS_RUNBOOK.md`](docs/OPERATIONS_RUNBOOK.md) and
  `docs/evidence/restore-drill.json`.
- `ops/backup_healthcheck.py` verifies backup freshness (default 24 h), private
  permissions, `SHA256SUMS`, manifest/encryption schema and authenticated v2 integrity
  (`--require-encryption`, `--require-auth-key`, `--deep`, `--fail-on-warning`, `--json`);
  legacy backups are reported unauthenticated. `ops/healthcheck.sh` combines `/ready`,
  backup health and disk threshold checks for cron/monitoring (exit 0/1/2, no secrets).
- Authorized CI/security gate: `.github/workflows/security.yml` runs policy/backup/
  healthcheck/gate tests, checksum-verified Gitleaks directory + full-history scans,
  checksum-verified Trivy/Bandit/Semgrep/pip-audit/npm audit via `ops/security_gate.sh`,
  and a Compose integration/migration/restore-drill job. `ops/security_gate.py` enforces
  `ops/security_exceptions.json` (91 exact vulnerability/secret/misconfiguration/SAST
  records, rationale + expiry **2027-03-31**; no broad suppressions). Latest local gate run
  (2026-12-26): **PASS**, 0 violations, 306 applied exceptions; the workflow itself has
  **not yet executed on GitHub Actions** from this environment (YAML/shell syntax-validated
  and gate script executed locally).
- **Remaining operational limits:** no WAL/PITR, off-host destination, key custody/KMS
  policy, schedule, external monitoring/alerting/paging integration, or approved RPO/RTO.
  Backup DR remains logical only and production readiness is blocked by residual CVEs and
  open owner decisions.

## Verification and tests

Fresh verification results below were executed on 2026-12-26 against the final built
Docker images (`trustfarm_innova2026-backend:latest`, `migrate`, `ai_service`, `web`,
`db`, `mqtt`, `clamav`, `tools` — pinned digests, flattened/non-root), the local
PostgreSQL/Mosquitto/ClamAV Compose stack and disposable containers; load/firmware entries
were unchanged from 2026-12-25. Raw evidence is committed under
[`docs/evidence/`](docs/evidence/). Tests use disposable `qa-e2e-*` synthetic
tenants/devices/zones and clean up afterwards; they never fault-inject seeded demo zones.
Browser and mobile results are automated headless/widget tests, not physical devices.

| Command / check | What it covers | Fresh result and evidence |
|---|---|---|
| `python3 tests/backup_crypto_test.py` | TFBK2 seal/open round-trip, wrong passphrase, tampered ciphertext/header/tag, truncated envelope, iterations bounds, passphrase permissions, domain-separated MAC | **6/6 passed** |
| `python3 tests/backup_healthcheck_test.py` | Freshness, private permissions, SHA256SUMS structure, manifest schema, legacy unauthenticated reporting, deep authenticated verification, strict flags | **7/7 passed** |
| `python3 tests/healthcheck_cli_test.py` | `ops/healthcheck.sh` readiness/backup/disk/JSON/exit-code behavior | **6/6 passed** |
| `python3 tests/security_gate_test.py` | Gate pass/fail policy: new Critical/High, secrets, SAST, dependency advisories, expired/malformed/empty exceptions, output redaction | **8/8 passed** |
| `docker compose exec -T backend python - < tests/unit_test.py` | Payload/measurement validation, clock skew/timestamps, assistant guardrails/retries/fallback, push crypto/providers/quiet hours/retry, WebSocket/MQTT/DB pool/ClamAV freshness/quarantine capacity/disk/worker staleness observability | **41/41 OK** — `unit_test.txt` |
| `python3 tests/platform_test.py` | Auth/sessions/refresh reuse/MFA/reset/lockout, RBAC + farm scope, direct RLS probes, farms/zones, alerts, tasks/work orders, reports/exports, notifications, assistant controls, org lifecycle/closure with session/service-grant/push-token revocation and delivery cancellation, member offboarding revocation | **39/39** — `platform_test.txt` |
| `python3 tests/communication_test.py` | Minimised contacts, DM/group/farm conversations, message idempotency/replies/edits/receipts/reactions/star/pin/search/forward, attachment validation + ClamAV clean scan + EICAR quarantine + access isolation + deletion, calls lifecycle/ICE, push registry/prefs/worker, WebSocket auth/presence/typing/live delivery/signalling, cross-tenant isolation + forced RLS | **7/7** — `communication_test.txt` |
| `python3 tests/iot_test.py` | Device registry/provisioning/claim, per-device broker credentials/client-id pinning, ACL isolation, payload validation, dedupe/sequence/clock skew, DLQ capture/replay, rotation/revocation, rate limit, legacy bridge, cross-tenant isolation | **18/18** — `iot_test.txt` |
| `python3 tests/smoke_test.py` (run twice consecutively) | Health/ready/metrics (no secrets), legacy API auth/RBAC, HTTP + MQTT telemetry, Green→Red fault flag/paused advice/alert on isolated disposable QA probe zone, schema tables/indexes, web shell | **31/31 on both runs** — `smoke_test.txt` |
| `K6_BIN="<custom tools>/k6/k6" python3 tests/load_test.py` | k6 read-path load (20 VUs peak, 60 s) + provisioned simulator MQTT telemetry against disposable QA tenant; local thresholds only (unchanged load scope, prior run) | **Passed** — `load_test.txt` |
| `ops/clean_db_check.sh` | Empty disposable `postgres:16` + final migrate/backend image: migrations `001`–`007` from scratch, idempotent second run, schema/RLS/policies/role inspection, empty-context `tf_app` RLS probes, `/health`, `/ready`, admin login/memberships, empty fresh customer zones/tasks | **Passed 2026-12-26** — `clean_db_migration.txt` |
| `ops/restore_drill.sh` | Authenticated TFBK2 v2 backup/restore into disposable `postgres:16`: wrong-passphrase + 7 tamper/truncation/missing/header cases, legacy compatibility/strict refusal/non-destructive migration, interrupted-restore rollback, row/RLS/policy/media verification; never touches live volume | **Passed 2026-12-26** — `restore-drill.json` |
| `cd firmware/esp32 && pio run` | ESP32 clean compile for `esp32dev` with pinned dependencies (compile only; unchanged firmware, prior run) | **SUCCESS** — `firmware_compile.txt` |
| `cd mobile && flutter analyze && flutter test` | Static analysis + unit/widget tests: API/models/session, 3D/dashboard, chat/AGRO, chat groups/reactions/replies/edits/calls UI, alert ack/resolve, field ops tasks/work orders/notifications, push prefs/provider truth/revocation, theme/language/palette | **No issues; 27 tests passed** — `mobile_flutter.txt` |
| Playwright browser audit | Chromium, WebKit, Firefox × desktop 1440×900 + mobile 390×844: landing/login, 20 `/app` routes (132 routes total), theme/language sync, Sinhala fonts/nav, Settings notifications/push live UI, disposable QA chat flow (participants, reaction, reply+quote, call overlay/hangup) | **6/6 runs passed; 0 console/page/request/server errors, 0 horizontal overflow, 0 unnamed controls; 132 routes** — `browser_audit.txt` / `browser_audit_results.json` |
| Security scan suite + CI gate | Custom secret scan, Gitleaks directory+full git history, Trivy image/fs/config, Bandit, Semgrep `p/security-audit`, pip-audit, npm audit, live headers/ports/users, `ops/security_gate.sh` against narrow expiring exceptions | **Gate PASS, 0 violations, 306 applied exceptions; 0 app-dependency vulns; 0 secrets; Bandit 20 Low / 0 Med / 0 High; 1 triaged SAST WARNING; residual base-image OS CVEs documented (1 Critical + High, 0 fixable)** — `security_scan.txt` |

**Measured load test (prior local run 2026-12-25, synthetic QA tenant; unchanged load
scope):** 802 iterations, 5,614 HTTP requests, 93.54 req/s, `http_req_failed` 0%, checks
100%; HTTP duration avg 151.85 ms, median 170.58 ms, p90 239.92 ms, p95 261.36 ms, p99
306.52 ms, max 415.24 ms; endpoint p95 farms 254.34 ms, status 294.52 ms, readings
264.21 ms; 65 telemetry readings ingested concurrently while the device stayed online;
dead letters unchanged (1 → 1). The k6 thresholds in `tests/load_test.js` are local smoke
guardrails only; approved launch/workload budgets remain open owner decision D33, and all
load data was synthetic (D34).

**Clean-database verification (fresh 2026-12-26T03:15:25Z):** empty disposable PostgreSQL 16
+ final backend image: migrations `001`–`007` applied on first run, second run
`Applied: []`; **55 public tables, 55 RLS-enabled, 54 FORCE RLS** (`schema_migrations`
RLS-only), **70 policies**; organisations `demo-farm`, `platform`; `tf_app` flags
`rolsuper=f`, `rolbypassrls=f`, `rolcreatedb=f`, `rolcreaterole=f`, `rolcanlogin=t`;
empty-context `tf_app` queries returned 0 for organisations/users/farms/zones/
conversations/messages/devices/push_devices/notifications/upload_quarantine/
notification_deliveries; disposable backend `/health` 200, `/ready` 200, admin login 200
with both memberships, fresh customer `/zones` `[]` and field tasks `[]`. Disposable
containers removed on exit; `CLEAN_DB_BACKEND_OK`.

**Restore drill (fresh 2026-12-26T03:20:40Z):** authenticated v2 TFBK2 backup/restore
(AES-256-CBC + independent HMAC-SHA256 encrypt-then-MAC, PBKDF2-HMAC-SHA256 600,000
iterations, encrypted manifest) into disposable `postgres:16` passed: no plaintext payload
or manifest in backup directory, outer SHA-256 and envelope HMAC verified before decrypt,
wrong passphrase rejected before target changes, 7 adversarial cases rejected (tampered DB
ciphertext/media tag/manifest with recomputed outer checksums, truncated DB envelope,
missing media envelope, modified envelope header, failed attempts left target untouched),
legacy v1 encrypted/plaintext restore with warning, strict-mode refusal before target
changes, non-destructive migration creating authenticated v2 backups with originals
preserved byte-for-byte and restorable, and interrupted restore rolled back to prior DB
state with media untouched and no leftover staging. 55 RLS-enabled tables, 70 policies,
migrations `001`–`007`, matching live vs restored row counts (organisations 2, users 1,
farms 1, zones 2, readings 13,900, audit_logs 1,009, conversations/messages/attachments 0
at drill time) and media 53 files / 258,048 bytes restored with member hashes verified.
Offsite upload was disabled during the drill and no backup data left the host. This is a
logical drill only; WAL/PITR, off-host storage, key custody, scheduling/external alerting
and approved RPO/RTO are not configured.

**Browser/UI checks (fresh 2026-12-26T03:29:13Z):** final 6-run Playwright audit passed
with zero console errors, page errors, failed requests, server errors, horizontal overflow
or unnamed interactive controls across landing, login and 20 `/app` routes per run (132
routes total); theme Light persisted across reload and synced across tabs; Sinhala set
`html lang="si"`, `data-lang="si"`, `tf.lang="si"` with Sinhala font fallbacks and
localised navigation, overflow 0; Settings showed live push providers
`web/android/ios: not configured`, worker running, disabled browser registration and
working quiet-hours toggle; a disposable QA chat flow exercised group participants dialog,
reaction, reply+quote and call overlay/hangup with the TURN warning and no-E2EE copy.
Headless WebKit lacks Web Push APIs (`warning=false`), and no physical iPhone/iPad/Android
device, microphone/camera hardware, remote peer/NAT traversal or assistive-technology audit
was executed.

**Mobile (fresh 2026-12-26T03:15:25Z):** `flutter analyze` — no issues; `flutter test` —
**27/27 passed** (including feature and widget tests for chat
groups/reactions/replies/edits/calls, field ops tasks/work orders/notifications, push
provider truth/token registration/revocation, alerts, AGRO, theme/language and palette). No
Android/iOS emulator or physical device run was executed; integration test requires a
device and `E2E_EMAIL`/`E2E_PASSWORD` for a disposable account.

**Firmware (prior 2026-12-25 run; unchanged firmware):** clean `pio run` in
`firmware/esp32` succeeded for `esp32dev` (RAM 16.0%, Flash 77.8%, `firmware.bin`
1,032,320 bytes, SHA-256
`e704ac796aa20f88569738d64fefa2f0378764d8018c5fe692ed88455c74b517`; `.pio/` git-ignored).
No board was attached, nothing was flashed, and no HIL/over-the-air/MQTT-TLS hardware test
ran.

## Configuration reference

Copy `.env.example` to `.env` and adjust. Docker Compose reads `.env` both for variable
substitution and as the backend `env_file`. Important server-side settings:

| Variable | Purpose |
|---|---|
| `ENVIRONMENT` | `development` (default) or `production` (enables strict secret validation at startup) |
| `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB` | PostgreSQL owner/migration credentials |
| `APP_DB_PASSWORD` | Password for runtime `tf_app` role (set by migration runner) |
| `JWT_SECRET`, `ADMIN_EMAIL`, `ADMIN_PASSWORD` | Token signing secret and seeded administrator |
| `MQTT_USER`, `MQTT_PASSWORD` | Shared backend/simulator ingestion account reconciled in broker dynamic security |
| `MQTT_DYNSEC_PASSWORD` | Broker admin password used by the backend to manage dynamic security (must match broker/healthcheck) |
| `MQTT_ALLOW_LEGACY` | Enable legacy shared-topic bridge (local demos only; disable in production) |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | Server-only Gemini Developer API key (leave blank for deterministic fallback) and optional model id; never place in browser/mobile/source/logs |
| `ASSISTANT_ENABLED_DEFAULT` | Default assistant enablement for newly created tenants (also requires subscription entitlement) |
| `CLAMAV_ENABLED`, `CLAMAV_HOST`, `CLAMAV_PORT`, `CLAMAV_TIMEOUT_SECONDS` | ClamAV scanner connection; enabled by default against private Compose service `clamav` |
| `CLAMAV_FAIL_CLOSED`, `CLAMAV_REQUIRE_CLEAN_DOWNLOAD`, `QUARANTINE_DIR` | Fail-closed upload rejection, clean-only downloads and private quarantine path |
| `CLAMAV_DB_DIR`, `CLAMAV_SIGNATURE_MAX_AGE_HOURS`, `QUARANTINE_MIN_FREE_MB`, `QUARANTINE_MAX_BYTES` | Signature freshness checks (default 72 h) and quarantine capacity/free-space fail-closed limits exposed on `/ready`/`/metrics` |
| `DB_POOL_SIZE`, `DB_MAX_OVERFLOW`, `DB_POOL_TIMEOUT_SECONDS`, `DB_POOL_RECYCLE_SECONDS` | SQLAlchemy connection pool sizing/timeouts/recycling; pool gauges on `/metrics` |
| `WS_MAX_CONNECTIONS_PER_USER`, `WS_IDLE_TIMEOUT_SECONDS`, `WS_AUTH_RECHECK_SECONDS` | WebSocket per-user connection cap, idle close timeout and session/revocation revalidation interval |
| `PUSH_WORKER_MAX_STALENESS_SECONDS` | Push worker liveness staleness threshold reported by `/ready` |
| `WEBRTC_STUN_URLS`, `WEBRTC_TURN_URL`, `WEBRTC_TURN_USERNAME`, `WEBRTC_TURN_CREDENTIAL` | Optional ICE infrastructure for WebRTC calls (no public STUN/TURN assumed; TURN credentials are served to authenticated clients via `/chat/ice-config`, so use short-lived credentials) |
| `WEBRTC_TURN_SHARED_SECRET`, `WEBRTC_TURN_URLS`, `WEBRTC_TURN_REALM`, `WEBRTC_TURN_TTL_SECONDS` | Preferred TURN REST ephemeral HMAC credentials (coturn `--use-auth-secret`); overrides static TURN credentials when set |
| `WEBRTC_SFU_NOTE`, `CALL_MAX_PARTICIPANTS` | Honest SFU configuration note (no SFU deployed) and server-enforced group-call mesh cap (default `4`) |
| `CHAT_UPLOAD_MAX_BYTES` | Optional attachment size-limit override (default 10 MiB); media stored on private `media_data` volume |
| `PUSH_WORKER_ENABLED`, `PUSH_WORKER_INTERVAL_SECONDS`, `PUSH_MAX_ATTEMPTS`, `PUSH_RETRY_BASE_SECONDS`, `PUSH_MAX_DEVICES_PER_USER` | Push delivery worker/retry/device-limit tuning; providers stay unconfigured until credentials are supplied |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Web Push VAPID credentials; public key may be served to authenticated clients, private key stays server-side |
| `FCM_PROJECT_ID`, `FCM_SERVICE_ACCOUNT_FILE` | Android FCM HTTP v1 service-account path/JSON (mount as secret outside repo) |
| `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_BUNDLE_ID`, `APNS_PRIVATE_KEY_FILE`, `APNS_USE_SANDBOX` | iOS APNs token-auth credentials (mount `.p8` as secret outside repo) |

Backup/restore environment variables (`TRUSTFARM_BACKUP_PASSPHRASE_FILE`,
`TRUSTFARM_BACKUP_PASSPHRASE`, `TRUSTFARM_BACKUP_REQUIRE_ENCRYPTION`,
`TRUSTFARM_BACKUP_PBKDF2_ITERATIONS`, `TRUSTFARM_BACKUP_RETENTION_DAYS`,
`TRUSTFARM_BACKUP_OFFSITE_CMD`, `TRUSTFARM_STRICT_BACKUP_FORMAT`, `ALLOW_LIVE_RESTORE`)
and healthcheck variables (`TRUSTFARM_BACKUP_ROOT`, `TRUSTFARM_BACKUP_MAX_AGE_HOURS`,
`TRUSTFARM_HEALTHCHECK_MIN_FREE_MB`, `TRUSTFARM_HEALTHCHECK_DISK_PATHS`,
`TRUSTFARM_READY_URL`) are documented in `docs/OPERATIONS_RUNBOOK.md` and
`ops/backup.sh`/`ops/restore.sh`/`ops/healthcheck.sh`. Additional optional tuning keys
(rate limits, telemetry skew/size limits, assistant quotas and cost rates) are defined in
`backend/app/config.py`.

## Honest limitations and open items

This is a substantial working foundation, not a certified production launch:

- **Owner decisions `TF-DEC-01`–`TF-DEC-41` are all still open** (pricing, retention,
  subprocessors/residency, DPA/legal terms, risk appetite, test-data policy, performance
  budgets, hardware certification, BYOK, PHI scope, etc.). The implementation provides safe
  reversible foundations and does not invent business/legal answers.
- **Gemini live generation was not executed** because no valid `GEMINI_API_KEY` was
  supplied to this environment. The adapter, configuration/status endpoints, streaming,
  quotas, guardrails and deterministic fallback are implemented and tested; confirm model
  discovery and live generation once the owner securely provisions a newly generated key.
- **Push providers remain unconfigured**: no VAPID/FCM/APNs credentials were supplied, so
  live push delivery was not verified and deliveries record `not_configured`. Web Push
  encryption/payload/VAPID code and FCM/APNs provider adapters are implemented and unit/
  integration-tested with mocks; configure server-side secrets and validate on real
  provider infrastructure before claiming push works end to end.
- **Calling dependencies:** optional static TURN and TURN REST ephemeral credentials are
  supported, but no coturn/public IP/DNS/TLS deployment exists in this environment; SFU is
  **not implemented/deployed** (API reports unconfigured); group calls are a 4-participant
  peer-to-peer mesh; there is no E2EE, no abuse-rate/telecom compliance certification, and
  remote call media/NAT traversal/background lifecycle was not tested on physical devices.
- **Malware scanning scope:** ClamAV is enabled and verified locally with clean upload +
  EICAR quarantine/fail-closed tests; signature freshness (`CLAMAV_SIGNATURE_MAX_AGE_HOURS`)
  and quarantine capacity/free-space checks are exposed on `/ready`/`/metrics` with
  fail-closed quarantine errors. External alerting integration for freshness/capacity
  failures, archive-bomb/AV-evasion testing and production resource sizing remain
  operational items. If `CLAMAV_ENABLED=false`, uploads are marked `unscanned` and must
  never be treated as clean.
- **Backups/DR:** authenticated v2 TFBK2 envelopes (AES-256-CBC + independent HMAC-SHA256
  encrypt-then-MAC, 600,000 default PBKDF2 iterations, encrypted manifest, verify-before-decrypt)
  are implemented with non-destructive legacy migration (`ops/migrate_backup.sh`), strict
  legacy refusal, backup truth/health checks (`ops/backup_healthcheck.py`), and a disposable
  adversarial restore drill (passed 2026-12-26). **Still missing for production DR:**
  off-host destination/upload is not configured (opt-in hook only), no KMS/key-custody
  policy, no configured schedule or external alerting integration, no WAL archiving/PITR,
  and approved RPO/RTO/retention remain owner/ops decisions. Without a passphrase backups
  are plaintext and the script warns (use `TRUSTFARM_BACKUP_REQUIRE_ENCRYPTION=1` to refuse).
- **Multi-tenant lifecycle/retention:** member suspension/revocation/removal and org
  suspension/closure revoke sessions, push tokens/deliveries and service grants as
  applicable; audit history is retained. Customer data/chat/media/backup retention,
  erasure, anonymisation, legal hold and post-closure disposition are **not decided**, and
  tenant-granular export/restore/reconciliation (M42) is not implemented; see owner
  decisions `TF-DEC-08`, `TF-DEC-21`, `TF-DEC-23`, `TF-DEC-24`, `TF-DEC-37`.
- **Not implemented / external dependencies:** email/SMS delivery providers (password-reset
  and invitation tokens require out-of-band/email delivery; no provider integration),
  billing/payment provider, SSO/SCIM, custom roles/permission builder, personal API
  tokens/webhooks, mobile/offline write sync queue, signed OTA/secure boot, tenant-granular
  restore/reconciliation, legacy data migration importers, tariff/bill reconciliation/M&V,
  weather SLA (Open-Meteo endpoint with fail-closed cache/503 when unavailable), BYOK/KMS
  lifecycle and PHI compliance register (M40–M46 remain blocked/not implemented; see Part
  VIII of `docs/TRUSTFARM_NEXT_PHASE.md`).
- **Residual security vulnerabilities / CI status:** final pinned/flattened images scan
  with Trivy 0.77.0 against cached DB snapshot 2026-12-24; **0 fixable** and **0
  application-dependency vulnerabilities** (pip-audit backend 51 / AI 29 packages; npm
  audit 0), but **27 unique unfixed Debian trixie base-image OS CVE IDs remain: 1 Critical
  (`CVE-2026-6653`, libxml2 in the DB image) and 85 High occurrences in the DB image plus
  53 High occurrences per backend/migrate/ai_service/tools image (86 vulnerability/package
  pairs; 0 fixable)**, plus 1 upstream snakeoil demo key in the pinned `postgres:16` base
  image. Production readiness stays **BLOCKED** while Critical/High persist; narrow
  exceptions in `ops/security_exceptions.json` expire **2027-03-31** and must be
  re-reviewed after refreshing pinned base digests. `ops/security_gate.py` (tested 8/8)
  fails closed on any new Critical/High, secret, blocking SAST/HIGH Bandit or dependency
  vulnerability. `.github/workflows/security.yml` enforces the gates on push/PR/daily but
  **has not yet executed on GitHub Actions from this local environment** (syntax-validated;
  `ops/security_gate.sh` was executed locally: PASS, 0 violations, 306 applied exceptions).
  Local Trivy scans used the cached 2026-12-24 DB after a network update timeout; CI uses a
  fresh DB. Semgrep reported 1 RFC-8291-required P-256 warning (exact SAST exception) and 3
  TypeScript partial-parse errors (0 high/critical); Gitleaks uses only two line-targeted
  regex allows for confirmed historical documentation false positives. No independent
  penetration test, authenticated DAST or third-party audit has run.
- **Hardware not validated:** firmware compiles cleanly for `esp32dev` with PlatformIO but
  has not been flashed; no HIL bench, field pilot, electrical/biogas certification or
  real-device soak/OTA test has run. MQTT TLS is not configured by default in Compose (see
  `mosquitto/mosquitto.conf`, `mosquitto/conf.d/README.md` and
  `firmware/esp32/README.md`); use TLS and `MQTT_ALLOW_LEGACY=false` before any pilot.
- **Operational hardening still required for production:** rotate all default/demo
  secrets, run behind HTTPS reverse proxy, restrict published ports/database access,
  configure off-host encrypted backups with key custody/scheduling/external alerting and
  approved RPO/RTO, MQTT TLS, log aggregation/SIEM/paging, incident-response rehearsal and
  GitHub-side CI validation + base-image refresh. Production startup refuses weak default
  secrets when `ENVIRONMENT=production`.
- **Models are trained on synthetic data** unless retrained with real pilot data
  (`ai_service/train.py`); trust/irrigation thresholds and battery SoC estimates are
  placeholders needing agronomic/electrical validation. `ai_service/models/*.joblib` is not
  committed; train models as described below if the mounted models directory is empty.
- **Historical documents/assets** in `docs/` (`TrustFarm_INNOVA_2026_Project_Report.*`,
  `INNOVA_2026_Advanced_Project_Presentation.pptx`, `docs/screenshots/`) describe the
  earlier baseline and were not regenerated. Parts I–VI of `docs/TRUSTFARM_NEXT_PHASE.md`
  are preserved; Part VII records the earlier follow-on snapshot and Part VIII is the
  authoritative 2026-12-26 final security/reliability audit record.
- **Mobile** is a broad field client, not full web parity: native plugins for attachment
  picker/upload, voice recording/playback, WebRTC call media and FCM/APNs push registration
  are unavailable in this build/pub cache, so mobile displays attachment metadata/scan
  state only, manages call lifecycle/history/signalling without media, and registers push
  tokens via a truthful manual provider-token dialog. Platform-admin screens, reports/
  export UI and model configuration remain web-only (API client helpers exist without
  dedicated screens). No app-store packaging/signing or physical Android/iOS device/
  emulator run was performed; theme/light rendering is verified by widget tests only.

## Training models (optional local retrain)

```bash
cd ai_service
pip install -r requirements.txt
python train.py            # synthetic demo data
# python train.py --csv data.csv   # columns: ts,soil1,soil2,temp,hum,rain
```

Models are written to `ai_service/models/*.joblib` (git-ignored) and mounted read-only into
the `ai_service` container.

## Documentation

- [`docs/TRUSTFARM_NEXT_PHASE.md`](docs/TRUSTFARM_NEXT_PHASE.md) — authoritative
  specification (Parts I–V audit/plan) plus historical Part VI delivery snapshot, Part VII
  follow-on addendum (25 December 2026) and Part VIII independent final security/
  reliability audit (26 December 2026).
- [`docs/OPERATIONS_RUNBOOK.md`](docs/OPERATIONS_RUNBOOK.md) — start/upgrade, migrations,
  authenticated backup v2/legacy migration/restore/drill/healthchecks, TLS/MQTT,
  WebRTC/TURN/SFU honesty, ClamAV/quarantine, push worker/providers/revocation, AGRO/Gemini,
  security gate/CI/residual CVEs, verification index and known gaps.
- [`.github/workflows/security.yml`](.github/workflows/security.yml) and `ops/security_gate.*`
  — continuous tests, secrets/dependency/container/SAST enforcement with narrow expiring
  exceptions and local-validation status.
- [`docs/evidence/`](docs/evidence/) — fresh 2026-12-26 raw evidence for unit/platform/
  communication/IoT/smoke tests, clean-DB migrations, authenticated restore drill, mobile
  tests, browser audit and security scan/gate; prior load and firmware evidence remain
  valid for unchanged scope.
- [`mobile/README.md`](mobile/README.md) — Flutter field-client scope, commands and limits.
- [`firmware/esp32/README.md`](firmware/esp32/README.md) — provisioning flow, `tf/v1`
  payload, buffering/TLS constraints and compile-only verification status.
