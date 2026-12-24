# TrustFarm INNOVA — trust-gated farm intelligence

Multi-tenant farm operations platform rebuilt from the authoritative specification in
[`docs/TRUSTFARM_NEXT_PHASE.md`](docs/TRUSTFARM_NEXT_PHASE.md). It covers validated IoT
telemetry, explainable trust scoring, advisory-only irrigation and energy guidance, a
role-aware unified workspace, platform administration, a server-side Gemini Developer API
assistant adapter with deterministic fallback, and honest trust/freshness indicators.

The assistant is **advisory only**. Nothing in this repository switches pumps, valves,
dosers or any physical equipment, and no actuation API or MQTT topic exists.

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
| `backend/` | Auth/sessions/MFA, RBAC, multi-tenant API, MQTT ingestion, trust pipeline, alerts, tasks, work orders, chat, assistant, exports, audit, platform operations, SQL migrations |
| `backend/app/migrations/` | Versioned owner-run SQL migrations `001_platform.sql` … `004_dead_letter_replay_policy.sql` |
| `ai_service/` | Trust engine, forecast, irrigation-need model and explanations (FastAPI + scikit-learn) |
| `web/` | Unified role-aware workspace: React 18, react-router-dom 6, Framer Motion, lucide-react, lazy Three.js 3D farm twin and custom SVG charts |
| `mobile/` | Flutter 3D-twin/showcase client (see `mobile/README.md`; web/PWA is the full workspace) |
| `firmware/esp32/` | ESP32 field-node source for the `tf/v1` device protocol (see `firmware/esp32/README.md`) |
| `mosquitto/` | Hardened broker config with Dynamic Security plugin |
| `tools/` | Simulator supporting both provisioned per-device mode and the demo-profile legacy bridge |
| `tests/` | Unit, integration, IoT/MQTT, smoke, and load tests |
| `db/init.sql` | Legacy bootstrap schema and demo farm/zones for first container start; backend migrations extend and harden it |
| `docs/` | Authoritative specification (Part V audit + Part VI delivery addendum) and historical baseline materials |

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
  starting Uvicorn. Migrations are idempotent, preserve existing legacy data, apply
  RLS/`FORCE ROW LEVEL SECURITY` and create the least-privilege runtime role `tf_app`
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
- PostgreSQL Row Level Security enabled and forced on all tenant tables (44 RLS+FORCE
  tables, 50 policies in the verified schema), with transaction-local context
  `app.current_org_id`, `app.current_user_id`, `app.is_platform`. Runtime role `tf_app`
  cannot bypass RLS.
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

UI engineering: custom CSS design system (fonts: Manrope and Fraunces variable via
`@fontsource-variable`), light/dark and high-contrast themes synced across tabs, responsive
layouts from 360 px phones to desktop, touch targets ≥ 44 px on coarse pointers, keyboard
navigation and visible focus, semantic landmarks/tables, a lazy-loaded Three.js 3D farm
twin with a 2D fallback and WebGL guard, and `prefers-reduced-motion` handling. Real data
is always used; no fake live values are shown.

### Farm Assistant (Gemini Developer API adapter)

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

### Mobile and firmware

- `mobile/`: Flutter 3D-twin showcase client with secure token storage, refresh-token
  rotation/retry, optional MFA code, last-known offline cache/status, trust/advice display.
  See [`mobile/README.md`](mobile/README.md) for scope limits and commands.
- `firmware/esp32/`: source updated for `tf/v1` per-device credentials, monotonic
  NVS-backed sequence numbers, receive-side-authoritative timestamps, bounded offline ring
  buffer/LWT status and optional TLS with root CA verification; no actuation code. See
  [`firmware/esp32/README.md`](firmware/esp32/README.md). **Not compiled/flashed here**
  (no PlatformIO toolchain or physical hardware in this environment).

## Verification and tests

All commands below were run against the local Docker Compose stack on 2026-12-24. Tests
create disposable `qa-e2e-*` tenants/devices/zones and clean them up afterwards; they never
fault-inject the seeded demo zones.

| Command | What it covers | Last verified result |
|---|---|---|
| `docker compose exec -T backend python - < tests/unit_test.py` | Measurement/device payload validation, assistant guardrails, provider timeout/error handling, trust helpers, migration helpers | 23/23 passed |
| `python3 tests/platform_test.py` | Auth/sessions/MFA/reset/lockout, RBAC, tenant isolation + direct RLS probes, farms/zones, alerts, tasks, work orders, chat, reports/exports, notifications, org lifecycle, assistant quotas/fallback/streaming, audit | 38/38 steps passed |
| `python3 tests/iot_test.py` | Device registry/provisioning/claim, per-device broker credentials, ACL isolation, payload validation, rate limiting, rotation/revocation, DLQ capture and replay | 18/18 steps passed |
| `python3 tests/smoke_test.py` | Legacy API compatibility, HTTP + MQTT telemetry, Green→Amber/Red trust transitions, paused advice, alerts, schema/RLS checks; fault injection runs on an isolated QA probe zone | 28/28 checks passed (run twice consecutively) |
| `K6_BIN=/path/to/k6 python3 tests/load_test.py` | Measured k6 read-path load (20 VUs peak, 60 s) against a disposable QA tenant while a provisioned simulator publishes MQTT telemetry; asserts no telemetry errors/dead-letter growth | Passed — see measured results below |

**Measured load test (latest local run, synthetic QA tenant):** 788 iterations, 5,516 HTTP
requests, 91.7 req/s, `http_req_failed` 0%, checks 100%; HTTP duration avg 154.77 ms,
median 173.88 ms, p90 252.12 ms, p95 278.62 ms, p99 329.91 ms, max 540.50 ms; endpoint p95
farms 259.73 ms, status 315.21 ms, readings 284.37 ms; 65 telemetry readings ingested
concurrently while the device stayed online; dead letters unchanged (0 → 0). The k6
thresholds in `tests/load_test.js` are local guardrails only; approved launch budgets
remain open owner decision D33, and all load data was synthetic (D34).

**Clean database verification:** an ephemeral empty PostgreSQL 16 instance plus backend
image was tested separately: migrations `001`–`004` applied from scratch, a second run was
idempotent (`Applied: []`), 48 public tables / 44 RLS+FORCE tables / 50 policies were
created, `tf_app` had `rolsuper=false` and `rolbypassrls=false`, empty-context `tf_app`
queries saw 0 organisations/farms/users, seeded organisations `platform` and `demo-farm`
existed, `/health` returned 200, admin login and `/me` memberships worked, and the new
empty customer had no farms.

**UI checks:** Playwright walkthroughs during this implementation verified landing, login,
customer/platform routes, command palette, notifications, mobile bottom dock/drawer, tablet
layout (820 px) and mobile (390 px) with zero console/page errors, zero unnamed controls
and zero horizontal overflow; entered assistant threads showed streaming fallback replies,
provider/mode/token details, feedback toasts and reload persistence. A newly provisioned
simulator device published 14 accepted telemetry messages and showed Green trust score 100
with `advisory_only: true`. Browser-walk and clean-DB helper scripts were temporary
verification tooling and are not committed.

**Mobile:** `flutter analyze` reported no issues; `flutter test` passed 12/12 tests.
Device/emulator integration tests were not executed (no emulator/device; integration test
requires `E2E_EMAIL`/`E2E_PASSWORD` for a disposable account).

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
| `GEMINI_API_KEY`, `GEMINI_MODEL` | Server-only Gemini Developer API key (leave blank for deterministic fallback) and optional model id |
| `ASSISTANT_ENABLED_DEFAULT` | Default assistant enablement for newly created tenants (also requires subscription entitlement) |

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
  an email provider or out-of-band token delivery), billing/payment provider, custom roles,
  SSO/SCIM, personal API tokens/webhooks, offline write sync, signed OTA, malware scanning
  of uploads/object storage, real weather SLA (the farm weather endpoint calls Open-Meteo
  when coordinates are configured and fails closed to cached data/503 otherwise),
  tenant-granular restore tooling, legacy data migration/importers, tariff/M&V, BYOK and PHI
  register (M40–M46 foundations are not implemented unless explicitly listed above).
- **Hardware not validated:** firmware is code-reviewed but not compiled/flashed; no HIL
  bench, field pilot, electrical/biogas certification or real-device soak test has run.
  MQTT TLS is not configured by default in Compose (see `mosquitto/mosquitto.conf` comments
  and `firmware/esp32/README.md`); use TLS and `MQTT_ALLOW_LEGACY=false` before any pilot.
- **Operational hardening still required for production:** rotate all default/demo
  secrets, run behind HTTPS, restrict published ports/database access, external backups and
  PITR/restore drills (owner RPO/RTO decision), independent penetration test, dependency/
  image/SAST/DAST scanning, observability/log aggregation and incident runbooks. Production
  startup refuses weak default secrets when `ENVIRONMENT=production`.
- **Models are trained on synthetic data** unless retrained with real pilot data
  (`ai_service/train.py`); trust/irrigation thresholds and battery SoC estimates are
  placeholders needing agronomic/electrical validation. `ai_service/models/*.joblib` is not
  committed; train models as described below if the mounted models directory is empty.
- **Historical documents/assets** in `docs/` (`TrustFarm_INNOVA_2026_Project_Report.*`,
  `INNOVA_2026_Advanced_Project_Presentation.pptx`, `docs/screenshots/`) describe the
  earlier baseline and were not regenerated for this rebuild. Use Part VI of
  `docs/TRUSTFARM_NEXT_PHASE.md` for current implementation traceability and evidence.
- **Mobile** is a Flutter 3D-twin/showcase client, not a full operations workspace; no
  app-store packaging/signing was performed.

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
  specification (Parts I–V audit/plan) plus **Part VI: Implementation delivery addendum**
  (requirement-to-delivery traceability, bug root causes, verification evidence, blockers,
  and production-readiness status).
- [`mobile/README.md`](mobile/README.md) — Flutter client scope, commands and limits.
- [`firmware/esp32/README.md`](firmware/esp32/README.md) — provisioning flow, `tf/v1`
  payload, buffering/TLS constraints and verification status.
