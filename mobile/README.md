# TrustFarm Mobile (Flutter client)

Flutter client for the TrustFarm INNOVA backend. The React web app remains the full
unified operations workspace for every role; this mobile app now covers the field-critical
experience: 3D farm twin, telemetry/trust overview, analytics, team chat, AGRO assistant,
alerts and profile preferences. Platform administration, tasks/work orders, inventory,
crops, reports/exports and model configuration remain web-only.

## What works

- Signs in with email/password against the FastAPI backend (`POST /auth/login`),
  optional MFA/recovery code, server error display.
- Stores tokens in platform secure storage (local fallback only when unavailable),
  sends bearer tokens, rotates the refresh token once on `401`, revokes on sign-out.
- **Overview / Twin / Analytics**: zones, latest validated reading, trust gate and
  explanation flags, advisory-only irrigation advice, charts and interactive 3D twin with
  reduced-motion handling and read-only last-known offline cache. Overview asks for the
  backend role label using `membership_role` with legacy `role` fallback.
- **Chat** (`lib/screens/chat_screen.dart`): conversation list with unread counts,
  thread history, sending messages, read marking, refresh and responsive conversation
  navigation. Advisory scope: team messaging only; attachments/voice/calls/reactions are
  web workspace features.
- **AGRO** (`lib/screens/agro_screen.dart`): assistant threads, new thread creation,
  message history, sending prompts, citations, provider/fallback details and explicit
  advisory-only notice (`advisory-only`, no equipment control).
- **Alerts**: list/refresh and detail-sheet actions **Acknowledge alert** and **Resolve
  alert** against backend endpoints with busy/error states and server refresh.
- **Appearance and language**: Profile controls for Dark / Light / System theme and
  English / සිංහල interface language, persisted locally. `lib/core/design.dart` carries a
  mutable semantic palette (`TfColors.applyTheme(light: ...)`) so light mode swaps
  surfaces, navigation, sheets, cards, buttons, gradients and charts app-wide; the app
  follows live platform brightness in System mode and updates system overlay style.
- Bottom bar exposes field-critical destinations `[Overview, Twin, Chat, AGRO, Alerts,
  Profile]` (Analytics remains reachable from dashboard metric cards/rail). Navigation
  labels and key UI strings localise EN/Sinhala via `controller.t(en, si)`.

## Scope limits (honest status)

- No platform-admin console, workspace switcher, tasks/work orders, crops/inventory,
  reports/exports or assistant model configuration; those live in the web workspace.
- Chat is text messaging with history/send/read state — no mobile attachment upload,
  voice notes, reactions, message editing/search/pins or WebRTC calls.
- No push notifications (FCM/APNs/Web Push not implemented); offline cache is read-only
  and does not queue mutations.
- Theme/language rendering is verified by Flutter widget tests and palette swap tests;
  **no physical Android/iOS device, emulator, iPhone or iPad run was executed** in this
  environment. Some 3D idle motion remains its own animated scene; reduced-motion setting
  is respected by scene widgets.
- No app-store packaging/signing was performed. Integration test requires explicit
  `E2E_EMAIL`/`E2E_PASSWORD` for a disposable QA account; no credentials are committed.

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
# Integration (requires a device/emulator and disposable QA account):
flutter test integration_test/app_test.dart -d <device> \
  --dart-define=API_URL=http://localhost:8000 \
  --dart-define=E2E_EMAIL=qa-owner@example.test \
  --dart-define=E2E_PASSWORD='<disposable-password>'
```

Latest verification (`docs/evidence/mobile_flutter.txt`, 2026-12-24):
`flutter analyze` — **No issues found**; `flutter test` — **21 tests passed** (existing
model/3D tests plus `test/features_test.dart` and `test/features_widget_test.dart`
covering chat/AGRO models and API parsing, alert acknowledge/resolve, controller state,
theme/language persistence, palette swap and widget rendering of chat, AGRO and profile
controls with mocked HTTP/secure storage). Device/emulator integration was not executed.
