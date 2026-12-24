# TrustFarm Mobile (Flutter twin / showcase client)

This is the Flutter 3D-twin showcase client. Per the product decision in
`docs/TRUSTFARM_NEXT_PHASE.md` (D9), the React web/PWA application is the full
unified operational workspace for all roles; the Flutter app remains the
mobile 3D-twin / showcase client and is not a second full operations UI.

## What works

- Signs in with email/password against the FastAPI backend (`POST /auth/login`).
- Optional MFA/recovery code field for accounts with MFA enabled; also shows
  server sign-in errors (locked account, MFA required, etc.).
- Stores access and refresh tokens in platform secure storage (with a local
  fallback only when secure storage is unavailable), sends the bearer token,
  rotates the refresh token once on a `401`, and revokes the session on sign-out.
- Displays zones, latest validated reading, trust gate result, irrigation
  advice, charts, alerts and the interactive 3D farm twin with offline caching
  of the last known API responses.
- The role label uses `membership_role` (e.g. `owner`, `farm_manager`) when the
  backend supplies it, falling back to the legacy `role` field.

## Scope limits (honest status)

- No workspace switcher or platform-admin console; those live in the web app.
- No task execution, chat, assistant, exports or offline write queue; field
  operations are PWA-first on the web.
- No app-store packaging/signing was performed as part of this repository work.
- Offline cache is read-only and shows last-known state with an offline marker;
  it does not queue mutations.
- Integration test requires explicit `E2E_EMAIL`/`E2E_PASSWORD` for a disposable
  QA account; no credentials are committed.

## Run

Start the Docker stack (`docker compose up -d`) then:

```bash
cd mobile
flutter pub get
flutter run --dart-define=API_URL=http://localhost:8000
# Android emulator: --dart-define=API_URL=http://10.0.2.2:8000
```

Tests:

```bash
flutter analyze
flutter test
# Integration (needs a live stack and a disposable account):
flutter test integration_test/app_test.dart -d <device> \
  --dart-define=API_URL=http://localhost:8000 \
  --dart-define=E2E_EMAIL=qa-owner@example.test \
  --dart-define=E2E_PASSWORD='<disposable-password>'
```

Verified in this environment: `flutter analyze` (no issues), `flutter test`
(12/12 passing). Device/emulator integration tests were not executed.
