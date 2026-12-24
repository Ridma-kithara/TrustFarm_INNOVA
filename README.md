# TrustFarm INNOVA — trust-gated farm intelligence

Multi-tenant farm operations platform rebuilt from the authoritative specification in
[`docs/TRUSTFARM_NEXT_PHASE.md`](docs/TRUSTFARM_NEXT_PHASE.md). It covers validated IoT
telemetry, explainable trust scoring, advisory-only irrigation and energy guidance, a
role-aware unified workspace, a tenant-isolated team communication platform (chat,
attachments/voice notes and WebRTC call signalling), platform administration, a
server-side Gemini Developer API assistant adapter (**AGRO**) with deterministic fallback,
and honest trust/freshness indicators.

The assistant is **advisory only**. Nothing in this repository switches pumps, valves,
dosers or any physical equipment, and no actuation API or MQTT topic exists.

> **Scope note:** The authoritative `docs/TRUSTFARM_NEXT_PHASE.md` is not edited by this
> implementation. Its Part VI records the earlier baseline delivery; follow-on work
> (communication platform, AGRO UI, appearance/i18n, expanded Flutter app, backup/restore
> tooling, firmware compile and latest verification) is documented in this README,
> [`docs/OPERATIONS_RUNBOOK.md`](docs/OPERATIONS_RUNBOOK.md) and
> [`docs/evidence/`](docs/evidence/).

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
   │   ├── Gemini Developer API via google-genai (server-side only, optional)
   │   └── REST /api/v1 (+ /v1 and legacy root aliases)
   ▼
web (React 18 + TypeScript + Vite + Three.js, served by nginx on :3000)
```

| Folder | Purpose |
|---|---|
| `backend/` | Auth/sessions/MFA, RBAC, multi-tenant API, MQTT ingestion, trust pipeline, alerts, tasks, work orders, chat/media/WebSocket/WebRTC signalling, assistant, exports, audit, platform operations, SQL migrations |
| `backend/app/migrations/` | Versioned owner-run SQL migrations `001_platform.sql` … `006_communication.sql` |
| `ai_service/` | Trust engine, forecast, irrigation-need model and explanations (FastAPI + scikit-learn) |
| `web/` | Unified role-aware workspace: React 18, TypeScript, React Router 7, Vite, Framer Motion, lucide-react, lazy Three.js 3D farm twin, custom SVG charts; Adaptive Dark/Light/System theme, EN/සිංහල UI (Tamil scaffold), Liquid Glass surfaces, WhatsApp-style chat and AGRO assistant |
| `mobile/` | Flutter field client: 3D twin, telemetry/analytics, text chat, AGRO threads/messages, alert acknowledge/resolve, Dark/Light/System theme + EN/Sinhala controls (see `mobile/README.md`) |
| `firmware/esp32/` | ESP32 field-node source for the `tf/v1` device protocol; compiled with PlatformIO, not flashed/HIL-tested (see `firmware/esp32/README.md`) |
| `mosquitto/` | Hardened broker config, Dynamic Security bootstrap and optional TLS fragment directory (`conf.d/`, no certs committed) |
| `ops/` | Logical backup (`backup.sh`), guarded restore (`restore.sh`) and disposable restore drill (`restore_drill.sh`) |
| `tools/` | Simulator supporting both provisioned per-device mode and the demo-profile legacy bridge |
| `tests/` | Unit, integration, communication, IoT/MQTT, smoke, WebSocket probe and load tests |
| `db/init.sql` | Legacy bootstrap schema and demo farm/zones for first container start; backend migrations extend and harden it |
| `docs/` | Authoritative specification (read-only), operations runbook and verification evidence |

## Quick start (Docker)

Requirements: Docker Desktop/Engine with Compose v2. Ports `3000` (web), `8000` (API),
`8001` (AI service), `5432` (PostgreSQL) and `1883` (MQTT) are published.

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
- The seeded administrator is a member of the `platform` organisation (`platform_owner`)
  and the `demo-farm` customer organisation (`owner`). Login defaults to the customer
  workspace; use the workspace switcher in the top bar to move to the platform workspace.
- On first start PostgreSQL runs `db/init.sql` (legacy tables + demo farm). The backend
  entrypoint runs `python -m app.migrate` using `MIGRATION_DATABASE_URL` (owner login) before
  starting Uvicorn. Migrations `001`–`006` are idempotent, preserve existing legacy data,
  apply RLS/`FORCE ROW LEVEL SECURITY` and create the least-privilege runtime role `tf_app`
  (`NOSUPERUSER`, `NOBYPASSRLS`). The API then runs with `DATABASE_URL` as `tf_app`, so
  PostgreSQL RLS and server-side policies both enforce tenant isolation.
- Existing Docker volumes (`trustfarm_innova2026_pgdata`, `trustfarm_innova2026_mqttdata`)
  are reused; do not delete volumes or reset the database unless you intend to destroy data.

### Demo simulators

The default `docker compose up -d` starts `db`, `mqtt`, `ai_service`, `backend` and `web`.
Simulators are under the optional `demo` profile.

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
- PostgreSQL Row Level Security enabled on all 53 public tables (52 tenant/infrastructure
  tables with `FORCE ROW LEVEL SECURITY`; `schema_migrations` has RLS without FORCE) with
  **68 policies** in the verified schema (migrations `001`–`006`), and transaction-local
  context `app.current_org_id`, `app.current_user_id`, `app.is_platform`. Runtime role
  `tf_app` cannot bypass RLS (`rolsuper=false`, `rolbypassrls=false`).
- Append-only `audit_logs` (the runtime role has no `UPDATE`/`DELETE`/`TRUNCATE` grant and
  a trigger blocks modification). Platform staff can obtain audited, time-bound service
  grants rather than unrestricted cross-tenant access.
- Invitations with single-use hashed tokens and explicit role/farm scope; last-owner
  protection; password reset tokens stored hashed with session revocation (email delivery
  is an external dependency; tokens are never returned by the API).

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
| `/app/support`, `/app/settings` | Support tickets and profile/appearance/security settings |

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
blob:`), `Permissions-Policy: geolocation=(), microphone=(self), camera=(self),
payment=(), usb=()`, `X-Frame-Options`, nosniff, Referrer-Policy and COOP headers; backend
sets matching defensive headers.

### Communication platform (web chat, media, calls)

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
  audio attachments; images, PDF/CSV/TXT/ZIP and short video are supported. UI states
  explicitly that files are type/size checked but **not malware-scanned**.
- Real-time WebSocket `/ws/chat` (bearer token + organisation in first auth frame; invalid
  auth closes socket) with presence, typing indicators, live message delivery and call
  signalling. PostgreSQL RLS + participant/farm permission checks enforced on every REST
  and WebSocket action.
- WebRTC calls: call start/incoming/accept/decline/end lifecycle and history via REST,
  SDP/ICE relayed only between call participants over authenticated WebSocket. Peer-to-peer
  mesh is capped at **4 participants** server-side (`CALL_MAX_PARTICIPANTS`). ICE servers
  come from optional `WEBRTC_STUN_URLS` / `WEBRTC_TURN_*` env via `/chat/ice-config`; no
  public STUN/TURN is assumed by default. There is **no E2EE and no managed TURN/SFU**;
  calls need HTTPS/localhost secure context and may fail across NATs without TURN.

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
  telemetry/analytics, text **Chat** (conversation list, history, send, read marking,
  refresh), **AGRO** threads/messages with citations/fallback badge and advisory notice,
  alert **Acknowledge/Resolve** actions, and persisted **Dark / Light / System** +
  **EN/සිංහල** controls backed by a dynamic semantic palette. Bottom bar exposes six
  field-critical destinations; see [`mobile/README.md`](mobile/README.md) for exact scope
  and limitations (no attachment/call support, no push, no physical-device run).
- `firmware/esp32/`: source updated for `tf/v1` per-device credentials, monotonic
  NVS-backed sequence numbers, receive-side-authoritative timestamps, bounded offline ring
  buffer/LWT status and optional TLS with root CA verification; no actuation code.
  **Compiled successfully for `esp32dev` with PlatformIO Core 6.2.0** (RAM 16.0%, Flash
  77.8%); **not flashed and not HIL/hardware-tested**. See
  [`firmware/esp32/README.md`](firmware/esp32/README.md) and
  `docs/evidence/firmware_compile.txt`.

### Operations tooling

- `ops/backup.sh` takes a logical backup (`pg_dump` custom format + gzipped media archive)
  with SHA-256 checksums and manifest; `ops/restore.sh` verifies checksums, targets an
  explicit PostgreSQL container, refuses the live Compose database unless
  `ALLOW_LIVE_RESTORE=1`, restores in one transaction and checks RLS/policies.
  `ops/restore_drill.sh` rehearses backup + restore into a disposable `postgres:16`
  container and writes evidence. See [`docs/OPERATIONS_RUNBOOK.md`](docs/OPERATIONS_RUNBOOK.md).
  WAL/PITR, encryption, off-host storage, scheduling and approved RPO/RTO are not configured
  and remain owner decisions/operational hardening items.

## Verification and tests

All results below were re-run on 2026-12-24 against the final rebuilt Docker images
(`trustfarm_innova2026-backend:latest`, `ai_service`, `web` with React Router 7.18.8) and
the local PostgreSQL/Mosquitto/backend stack. Raw evidence is committed under
[`docs/evidence/`](docs/evidence/). Tests use disposable `qa-e2e-*` synthetic
tenants/devices/zones and clean up afterwards; they never fault-inject seeded demo zones.

| Command / check | What it covers | Fresh result and evidence |
|---|---|---|
| `docker compose exec -T backend python - < tests/unit_test.py` | Payload/measurement validation, clock skew/ms timestamps, assistant guardrails/refusals, provider retry/timeout/empty handling, key not exposed, trust helpers, production secret validation | **23/23 OK** — `unit_test.txt` |
| `python3 tests/platform_test.py` | Auth/sessions/refresh reuse/MFA/reset/lockout, RBAC + farm scope, direct RLS probes, farms/zones, alerts, tasks/work orders, legacy chat, reports/exports, notifications, org lifecycle/closure, assistant entitlement/quotas/fallback/SSE/isolation, audit | **38/38** — `platform_test.txt` |
| `python3 tests/communication_test.py` | Minimised contacts, DM/group/farm conversations, message idempotency/replies/edits/receipts/reactions/star/pin/search/forward, attachments magic-byte validation + access isolation + deletion, calls lifecycle/ICE, WebSocket auth/presence/typing/live delivery/signalling, cross-tenant isolation + forced RLS | **6/6** — `communication_test.txt` |
| `python3 tests/iot_test.py` | Device registry/provisioning/claim, per-device broker credentials/client-id pinning, ACL isolation with ephemeral scoped test publisher, payload validation, dedupe/sequence/clock skew, DLQ capture/replay, rotation/revocation, rate limit, legacy bridge, cross-tenant isolation | **18/18** — `iot_test.txt` |
| `python3 tests/smoke_test.py` (run twice consecutively) | Health, legacy API auth/RBAC, HTTP + MQTT telemetry, Green→Red fault flag/paused advice/alert on isolated disposable QA probe zone, schema tables/indexes, web shell | **28/28 on both runs** — `smoke_test.txt` |
| `K6_BIN="<custom tools>/k6/k6" python3 tests/load_test.py` | k6 read-path load (20 VUs peak, 60 s) + provisioned simulator MQTT telemetry against disposable QA tenant; thresholds are local guardrails only | **Passed** — `load_test.txt` |
| Disposable clean-database migration check | Empty `postgres:16` + final migrate/backend image: migrations `001`–`006` from scratch, idempotent second run, schema/RLS/policies/role inspection, empty-context `tf_app` RLS probes, `/health`, admin login/memberships, empty fresh customer zones | **Passed** — `clean_db_migration.txt` |
| `ops/restore_drill.sh` | Logical backup (`pg_dump` + media tar + checksums + manifest) restored into disposable `postgres:16`; row-count comparison, RLS/policies/migrations, media extraction; never touches live volume | **Passed** — `restore-drill.json` |
| `cd firmware/esp32 && pio run` | ESP32 compile for `esp32dev` with pinned dependencies (compile only) | **SUCCESS** — `firmware_compile.txt` |
| `cd mobile && flutter analyze && flutter test` | Static analysis + unit/widget tests: API/models/session, 3D/dashboard, chat/AGRO models/API/widgets, alert ack/resolve, theme/language persistence, dynamic palette | **No issues; 21 tests passed** — `mobile_flutter.txt` |
| Playwright browser audit | Chromium, WebKit, Firefox × desktop 1440×900 + mobile 390×844: landing/login, 20 `/app` routes, theme/language selectors, Sinhala fonts/nav, cross-tab theme+lang sync, chat/AGRO light-mode overflow, mobile chat navigation; screenshots temporary | **6/6 runs passed; 0 console/page errors, 0 failed requests, 0 horizontal overflow, 0 unnamed controls** — `browser_audit.txt` / `browser_audit_results.json` |
| Secret + dependency scan | High-signal secret pattern scan of tracked/non-ignored files, tracked `.env`/key/cert check, client-side Gemini value check, firmware `setInsecure()` check, `npm audit --omit=dev` | **No secret/key hits; 0 npm vulnerabilities** after upgrading `react-router-dom` to `7.18.8` — `security_scan.txt` |

**Measured load test (latest local run, synthetic QA tenant):** 848 iterations, 5,936 HTTP
requests, 98.6 req/s, `http_req_failed` 0%, checks 100%; HTTP duration avg 142.12 ms,
median 162.57 ms, p90 227.56 ms, p95 245.79 ms, p99 281.77 ms, max 376.93 ms; endpoint p95
farms 235.93 ms, status 274.94 ms, readings 248.13 ms; 65 telemetry readings ingested
concurrently while the device stayed online and mirrored `online`; dead letters unchanged
(1 → 1). The k6 thresholds in `tests/load_test.js` are local smoke guardrails only;
approved launch/workload budgets remain open owner decision D33, and all load data was
synthetic (D34).

**Clean-database verification:** empty disposable PostgreSQL 16 + final backend image:
migrations `001`–`006` applied on first run, second run `Applied: []`; **53 public tables,
53 RLS-enabled, 52 FORCE RLS** (`schema_migrations` RLS-only), **68 policies**; organisations
`demo-farm`, `platform`; `tf_app` flags `rolsuper=f`, `rolbypassrls=f`, `rolcreatedb=f`,
`rolcreaterole=f`, `rolcanlogin=t`; empty-context `tf_app` queries returned 0 for
organisations/users/farms/zones/conversations/messages; disposable backend `/health` 200,
admin login 200 with both memberships, fresh customer `/zones` `[]`. Disposable container
removed on exit.

**Restore drill:** logical backup/restore into disposable `postgres:16` passed: 53
RLS-enabled tables, 68 policies, migrations `001`–`006`, matching live vs restored counts
(organisations 3, users 3, farms 2, zones 3, readings 13,884, conversations 2, messages 11,
attachments 4, audit_logs 649) and 19 media files / 118,784 bytes. This is a logical drill
only; WAL/PITR and approved RPO/RTO are not configured.

**Browser/UI checks:** final 6-run Playwright audit passed with zero console errors, page
errors, failed requests, horizontal overflow or unnamed interactive controls across landing,
login, and 20 `/app` routes per run; theme Light persisted across reload and synced across
tabs; Sinhala set `html lang="si"`, `data-lang="si"`, `tf.lang="si"` with Sinhala font
fallbacks and localised navigation, overflow 0; mobile chat/AGRO pages rendered without
overflow. The seeded demo workspace had 0 conversations and AGRO prompt suggestions were
not shown in that seeded disabled state, so empty states were exercised; functional
chat/AGRO/alert flows are covered by backend integration and mobile widget tests. Physical
iPhone/iPad, real mobile browsers and assistive-technology audits were not run.

**Mobile:** `flutter analyze` — no issues; `flutter test` — **21/21 passed** (including new
feature and widget tests). No Android/iOS emulator or physical device run was executed;
integration test requires a device and `E2E_EMAIL`/`E2E_PASSWORD` for a disposable account.

**Firmware:** `pio run` in `firmware/esp32` succeeded for `esp32dev` (RAM 16.0%, Flash
77.8%, `firmware.bin` 1,032,320 bytes; `.pio/` git-ignored). No board was attached, nothing
was flashed, and no HIL/over-the-air/MQTT-TLS hardware test ran.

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
| `WEBRTC_STUN_URLS`, `WEBRTC_TURN_URL`, `WEBRTC_TURN_USERNAME`, `WEBRTC_TURN_CREDENTIAL` | Optional ICE infrastructure for WebRTC calls (no public STUN/TURN assumed; TURN credentials are served to authenticated clients via `/chat/ice-config`, so use short-lived credentials) |
| `CALL_MAX_PARTICIPANTS` | Server-enforced group call mesh cap (default `4`) |
| `CHAT_UPLOAD_MAX_BYTES` | Optional attachment size-limit override (default 10 MiB); media stored on private `media_data` volume |

Additional optional tuning keys (rate limits, telemetry skew/size limits, assistant quotas
and cost rates) are documented as comments in `.env.example` and defined in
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
- **Not implemented / external dependencies:** email/SMS/push delivery providers (in-app
  notifications and invitation/reset token mechanics only; password-reset delivery requires
  an email provider or out-of-band token delivery), Web Push/FCM/APNs push notifications,
  billing/payment provider, custom roles, SSO/SCIM, personal API tokens/webhooks, offline
  write sync, signed OTA, malware/virus scanning of uploads (attachments are only MIME/
  magic-byte/size validated and are explicitly marked unscanned in the UI), managed
  TURN/SFU or E2EE for calls (peer-to-peer mesh max 4; STUN/TURN must be supplied and calls
  need HTTPS/localhost), real weather SLA (the farm weather endpoint calls Open-Meteo when
  coordinates are configured and fails closed to cached data/503 otherwise),
  tenant-granular restore tooling (only logical full-database backups/restore are provided),
  legacy data migration/importers, tariff/M&V, BYOK and PHI register (M40–M46 foundations
  are not implemented unless explicitly listed above).
- **Hardware not validated:** firmware compiles for `esp32dev` with PlatformIO 6.2.0 but
  has not been flashed; no HIL bench, field pilot, electrical/biogas certification or
  real-device soak/OTA test has run. MQTT TLS is not configured by default in Compose (see
  `mosquitto/mosquitto.conf`, `mosquitto/conf.d/README.md` and
  `firmware/esp32/README.md`); use TLS and `MQTT_ALLOW_LEGACY=false` before any pilot.
- **Operational hardening still required for production:** rotate all default/demo
  secrets, run behind HTTPS, restrict published ports/database access, encrypted off-host
  backups with scheduling/monitoring and approved RPO/RTO (the new backup/restore scripts
  are logical only; no WAL/PITR, encryption, off-host upload or schedule is configured),
  independent penetration test, dependency/image/SAST/DAST scanning in CI (the npm audit
  was run manually and found 0 vulnerabilities after the React Router 7.18.8 upgrade; no
  Python/IaC/image scanner was installed), observability/log aggregation and incident
  runbooks. Production startup refuses weak default secrets when `ENVIRONMENT=production`.
- **Models are trained on synthetic data** unless retrained with real pilot data
  (`ai_service/train.py`); trust/irrigation thresholds and battery SoC estimates are
  placeholders needing agronomic/electrical validation. `ai_service/models/*.joblib` is not
  committed; train models as described below if the mounted models directory is empty.
- **Historical documents/assets** in `docs/` (`TrustFarm_INNOVA_2026_Project_Report.*`,
  `INNOVA_2026_Advanced_Project_Presentation.pptx`, `docs/screenshots/`) describe the
  earlier baseline and were not regenerated. `docs/TRUSTFARM_NEXT_PHASE.md` Part VI is the
  earlier implementation snapshot and was intentionally **not edited**; current follow-on
  delivery, evidence and limits are in this README, `docs/OPERATIONS_RUNBOOK.md` and
  `docs/evidence/`.
- **Mobile** is now a field client with chat (text), AGRO, alerts and theme/language, but
  not full operations parity (no attachments/voice/calls/reactions, platform admin, tasks,
  reports or push); no app-store packaging/signing or physical device/emulator run was
  performed. Light mode is implemented via the dynamic palette and verified by widget
  tests, not on physical devices.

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
  specification (Parts I–V audit/plan) plus historical Part VI delivery snapshot
  (read-only; predates the follow-on communication/mobile/ops/compile work recorded here).
- [`docs/OPERATIONS_RUNBOOK.md`](docs/OPERATIONS_RUNBOOK.md) — start/upgrade, migrations,
  backup/restore/restore-drill, TLS/MQTT, WebRTC/TURN, AGRO/Gemini, security checks,
  verification index and known gaps.
- [`docs/evidence/`](docs/evidence/) — fresh raw evidence for unit/platform/communication/
  IoT/smoke/load tests, clean-DB migrations, restore drill, firmware compile, mobile tests,
  browser audit and security/secret scans.
- [`mobile/README.md`](mobile/README.md) — Flutter field-client scope, commands and limits.
- [`firmware/esp32/README.md`](firmware/esp32/README.md) — provisioning flow, `tf/v1`
  payload, buffering/TLS constraints and compile-only verification status.
