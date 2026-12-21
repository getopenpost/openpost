# OpenPost Mobile

OpenPost Mobile is a standalone Expo app. It uses native tabs and platform controls instead of a web view, and talks to the same `/api/v1` contract as the web app.

## What it includes

- OpenPost Hosted or a self-hosted HTTPS server
- Email, password, TOTP, and browser device pairing
- Workspace selection and secure token storage
- Ideate: one idea, four options, generated visuals, and voice defaults
- Quick draft capture, the full composer, photos, and Android share capture
- Destination selection, per-platform text, scheduling, and publish now
- Calendar, queue, retry state, and provider-level post results
- Inbox with existing-chat DMs, public comment replies, saved drafts, and provider-confirmed outcomes
- Posts, New, Inbox, and More navigation, with Analytics and Media under More
- Video capture and projects, plus stored account and destination analytics
- Shared web theme tokens, icon packs, and Bayer textures, with native safe areas

Account and workspace settings stay in the web app. Use **Open web app** in the workspace menu, available from the OpenPost header.

For a self-hosted server behind an authenticating reverse proxy, open **Advanced: proxy headers** during server setup and add the header names and values supplied by your proxy. Then choose **Connect to server**. For example, Cloudflare Access uses `CF-Access-Client-Id` and `CF-Access-Client-Secret`; Pangolin uses `P-Access-Token-Id` and `P-Access-Token`.

Edit these credentials later under **Proxy headers** in the workspace menu. Values stay in secure storage on this device and are cleared when you clear or change servers. They accompany requests only to your configured self-hosted server. `Authorization` and `X-OpenPost-*` headers are reserved by the app.

With proxy headers enabled, media previews download to temporary local files before opening. Videos finish downloading before playback starts. Requests carrying proxy credentials reject redirects; use your server's final address.

## Prerequisites

- Bun from the root Devenv shell
- For iOS: macOS, Xcode, and an iOS simulator or device
- For Android: JDK 21
- For Android: SDK platform 36, build tools 36.0.0, NDK 27.1.12297006, and CMake 3.22.1
- For Android: a device or emulator for install checks

Run all mobile commands from this directory.

## Install and check

```sh
bun install --frozen-lockfile
bun run check
```

`bun run check` runs `bun check` (typecheck), `bun lint`, the mobile unit tests, theme and platform-mark consistency checks, and Expo Doctor. `packages/api-contract` owns the generated declarations shared by web and mobile. After a backend contract change, regenerate them from the repository root:

```sh
bun run --filter @openpost/web generate:types
```

## Run on iOS

With Xcode configured and a simulator or device selected:

```sh
bun run ios
```

Use a native build for camera, media permissions, and native navigation checks. Expo Go does not cover every native dependency.

## Run on Android

For normal development with an attached device or running emulator:

```sh
bun run android
```

Expo Go can show JavaScript-only screens, but it cannot test the native share receiver. Use the native Android build for full testing.

## Build an installable APK

```sh
bun run build:android:apk
```

The command does a clean Expo prebuild, compiles only `arm64-v8a`, and writes:

```text
android/app/build/outputs/apk/release/app-release.apk
```

This local APK uses Android's generated debug key. It is fit for emulator, device, and private preview installs. It is not a Play Store or production release signature.

Install and launch it with:

```sh
adb install -r android/app/build/outputs/apk/release/app-release.apk
adb shell am start -n com.openpost.app/.MainActivity
```

Inspect the package before sharing it:

```sh
unzip -t android/app/build/outputs/apk/release/app-release.apk
"$ANDROID_HOME/build-tools/36.0.0/apksigner" verify --verbose --print-certs \
  android/app/build/outputs/apk/release/app-release.apk
"$ANDROID_HOME/build-tools/36.0.0/aapt" dump badging \
  android/app/build/outputs/apk/release/app-release.apk | head
shasum -a 256 android/app/build/outputs/apk/release/app-release.apk
```

## Build the CI release candidate

```sh
bun run build:android:candidate
```

This produces the unsigned universal candidate at:

```text
android/app/build/outputs/apk/release/app-release-unsigned.apk
```

Do not send or publish that unsigned file as an installable release. Candidate CI keeps it unchanged. The tag release workflow signs and verifies that exact candidate with the project release key, then publishes it as `openpost-app-android.apk`.

## GitHub Actions

The **Native mobile Android candidate** job in `.github/workflows/ci.yml` runs when `apps/mobile/`, `apps/web/openapi.json`, `packages/api-contract/`, or `packages/query-catalog/` changes. It:

1. Installs the pinned Android SDK parts and mobile lockfile.
2. Runs `bun run check`.
3. Builds the unsigned universal release candidate.
4. Checks the APK archive and records its SHA-256 digest.
5. Uploads the unsigned release input for the tag workflow.
6. Signs a separate installable preview with Android's debug key and uploads it for device checks.

The two artifacts have different names so no one can mistake a preview signature for the release input.

## Generated native projects

`android/` and `ios/` come from Expo prebuild and stay out of Git. Put persistent native configuration in `app.json` or a config plugin under `plugins/`. Never edit generated Gradle or Xcode files as the source of truth.

The release-signing plugin intentionally fails if Expo changes the Gradle template it patches. That makes a signing drift visible during prebuild instead of silently shipping a debug-signed release candidate.

## Main code seams

- `src/lib/server.ts`: server state and readiness probe
- `src/lib/api/token-store.ts`: token and workspace state in SecureStore
- `src/lib/api/client.ts`: typed OpenAPI client backed by the shared contract
- `../../packages/api-contract/`: the generated API declarations for web and mobile
- `../../packages/query-catalog/`: shared Query keys, policies, and read definitions
- `src/lib/auth.ts`: login, TOTP, and pairing
- `src/lib/media.ts`: direct upload sessions
- `src/lib/share.ts`: content received from the Android share sheet
- `src/lib/inbox/`: foreground updates, durable reply sessions, collection and job outcomes
- `src/app/`: Expo Router screens and native tabs

For background on local production builds and APKs, see the [Expo local app development guide](https://docs.expo.dev/guides/local-app-development/), [local production guide](https://docs.expo.dev/guides/local-app-production/), and [APK guide](https://docs.expo.dev/build-reference/apk/).

## UI

Content sections sit on the screen canvas. Use cards only for isolated surfaces. Filled action and icon buttons use the shared `@openpost/dither/paint` Bayer gradient, with fixed endpoints and a density transition on press, hover, and keyboard focus. Reduced motion changes the state immediately. Native palettes keep text contrast at 4.5:1 and the two material colors between 1.18:1 and 1.8:1.

The four tabs (Posts, New, Inbox, More) mirror the web phone navigation. Keep page titles and introductory copy out of this chrome. Capture, writing, and chart panels use a static shared Bayer texture; content rows stay on the canvas.

Posts retains Drafts, Calendar, and Queue. New opens the compose entry. More holds Analytics, Media, Video, Ideate, Appearance, and Privacy. Inbox keeps Chats and Comments separate; conversation and comment details hide the tab bar. Provider configuration remains in account settings on the web.

Generate labelled sample galleries with `bun run capture:mobile-screenshots` from the repository root. The maintained flows live in `tests/screenshots/`; the shipping entry never imports their data. Capture both schemes, software-keyboard layout, enlarged text, and failure recovery before accepting Inbox UI changes.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/screenshots/mobile-inbox-gallery-dark.png">
  <img src="../../assets/screenshots/mobile-inbox-gallery-light.png" alt="Native Inbox sample data: Chats, conversation, Comments, public reply, and Media" width="100%">
</picture>

On iOS, `NativeText` lets Dynamic Type choose its line box at enlarged sizes. Use it for display text instead of fixed-height React Native text.

The calendar shows a compact month above the selected day’s agenda. Date targets stay at least 44 points, with horizontal scrolling when enlarged text needs more width. Posts appear in time order, and changing months preserves the selected day, clamped to the destination month.

Analytics uses the shared query catalogue and server-owned aggregates. Top destinations use the server ranking; never aggregate a partial content page into purported whole-post totals.
