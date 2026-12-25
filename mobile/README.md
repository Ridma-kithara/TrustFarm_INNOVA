# TrustFarm Mobile (Flutter client)

Flutter client for the TrustFarm INNOVA backend. The React web app remains the full
unified operations workspace for every role; this mobile app covers the field-critical
experience plus expanded communication, notifications, tasks/work orders and parity
controls: 3D farm twin, telemetry/trust overview, analytics, team chat, AGRO assistant,
alerts, field operations, and profile/preferences/push settings. Platform administration
screens, reports/export UI, crops/inventory and model configuration remain web-only.

## What works

- Signs in with email/password against the FastAPI backend (`POST /auth/login`),
  optional MFA/recovery code, server error display.
- Stores tokens in platform secure storage (local fallback only when unavailable),
  sends bearer tokens, rotates the refresh token once on `401`, revokes on sign-out.
- **Overview / Twin / Analytics**: zones, latest validated reading, trust gate and
  explanation flags, advisory-only irrigation advice, charts and interactive 3D twin with
  reduced-motion handling and read-only last-known offline cache. Overview asks for the
  backend role label using `membership_role` with legacy `role` fallback.
- **Chat** (`lib/screens/chat_screen.dart`): conversation list with unread counts, thread
  history, sending messages, read marking, refresh and responsive conversation
  navigation; direct/group/farm conversation creation, group participant add/remove,
  mute/archive, replies with quote display, edits, soft delete, reactions (allowlisted
  emoji), star/pin; attachment metadata and scan status are displayed on messages (no
  upload/voice capture in this build); audio/video call buttons, call history, accept/
  decline/end lifecycle and ICE/SFU/TURN honesty text from the real API. No native WebRTC
  media plugin is bundled, so call buttons manage signalling/lifecycle only.
- **AGRO** (`lib/screens/agro_screen.dart`): assistant threads, new thread creation,
  message history, sending prompts, citations, provider/fallback details and explicit
  advisory-only notice (`advisory-only`, no equipment control).
- **Alerts**: list/refresh and detail-sheet actions **Acknowledge alert** and **Resolve
  alert** against backend endpoints with busy/error states and server refresh; critical
  alert banner/badge.
- **Field** (`lib/screens/field_ops_screen.dart`): notifications inbox with unread state,
  mark-read/mark-all-read, task list/create/status transition/update notes, and work-order
  list/create/status transition using real tenant-scoped APIs.
- **Profile & notifications**: Dark / Light / System theme and English / සිංහල language
  persisted locally with app-wide dynamic semantic palette (`TfColors.applyTheme`), Liquid
  Glass surfaces, motion/quality/polling settings; notification preferences (alerts/tasks/
  work orders/chat categories, quiet hours with timezone and allow-critical, push/email/SMS
  switches), live push provider status (web/android/ios configured or `not configured`,
  worker state), registered device list with revoke, and a truthful manual provider-token
  registration dialog (Android FCM/iOS APNs token, hashed server-side, never shown again).
- Bottom bar exposes field-critical destinations `[Overview, Twin, Chat, AGRO, Alerts,
  Profile, Field]`; Analytics remains reachable from dashboard metric cards/desktop rail.
  Navigation labels and key UI strings localise EN/Sinhala via `controller.t(en, si)`.

## Scope limits (honest status)

- **No native plugins for attachments/voice/push/WebRTC media in this build.** The pub
  cache used for this environment did not contain verified image/file picker, audio
  recorder/player, native FCM/APNs push SDK or `flutter_webrtc` plugins, so those
  capabilities are not faked:
  - No mobile attachment upload or voice recording/playback (web supports both; mobile
    displays attachment metadata/scan state on messages).
  - No native WebRTC audio/video media path; call lifecycle/history/signalling and ICE
    status work against the real API, requiring a native RTC plugin for media.
  - No automatic FCM/APNs token acquisition or OS notification display; push device
    registry and server-side preferences are real, with manual provider-token registration.
- No dedicated platform-admin console, reports/exports, crops/inventory or assistant
  model-configuration screens (API client helpers exist for some platform endpoints but no
  screens); those live in the web workspace. No mobile write-sync/offline mutation queue;
  offline cache is read-only.
- Chat shows server-side scan states for attachments; it has no local scan capability and
  never claims unscanned files are clean.
- Theme/language/Liquid Glass rendering is verified by Flutter widget tests and palette
  swap tests; **no physical Android/iOS device, emulator, iPhone or iPad run was executed**
  in this environment.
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

Latest verification (`docs/evidence/mobile_flutter.txt`, 2026-12-25): `flutter analyze` —
**No issues found**; `flutter test` — **27 tests passed** (existing model/3D tests plus
`test/features_test.dart` and `test/features_widget_test.dart` covering API/model parsing,
chat groups/reactions/replies/edits/calls, AGRO, alert acknowledge/resolve, field-ops
notifications/tasks/work orders, notification prefs/quiet hours/push provider truth/token
registration/revocation, controller state, theme/language persistence, palette swap and
widget rendering with mocked HTTP/secure storage). Device/emulator integration was not
executed.
