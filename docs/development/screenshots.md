# Product screenshots

Canonical product images live in `assets/screenshots/` and are embedded by user
guides and marketing surfaces. They are captured deterministically (seeded
fixtures, fixed clock, 1440×960 at 2x, dark and light) by
`tests/capture/product-screenshots.spec.ts`.

## Refreshing after a UI change

For local review, run the full pipeline from the repository root.

```sh
bun run capture:product-screenshots
```

This captures the images, optimizes them to WebP and syncs public copies. Inspect changed images under `assets/screenshots/` for clipping and stale content. Fix broken locators in the capture spec alongside the UI. Leave local captures uncommitted. The [refresh workflow](#scheduled-drift-check) produces the images for review and merge.

## Refresh the README thread

Capture the lead image in both themes with the checkout’s test database:

```sh
bun run capture:thread
```

Check the two posts, tram photo, and account preview in `main-{light,dark}.webp`. Docs and marketing use that unframed screenshot. The README uses `readme-hero-{light,dark}.webp`, with the calendar phone overlapping the desktop on a transparent background. Check the shadows against both GitHub themes.

## Using a screenshot in the docs

Reference both schemes with the `Screenshot` component, beside the step it helps:

```mdx
<Screenshot
  src="/docs/assets/screenshots/<name>-light.webp"
  darkSrc="/docs/assets/screenshots/<name>-dark.webp"
  alt="What the image shows."
  caption="What the reader should notice."
/>
```

Then list both files in the `docs` surface in `scripts/asset-surfaces.ts` and run `bun scripts/sync-assets.mjs`. The sync fails when the surface lists an image no page references, so remove the entries when a page drops an image. For a new subject, add a capture to `tests/capture/product-screenshots.spec.ts` instead of committing a hand-taken image, so the next capture run refreshes it.

## Scheduled drift check

Dispatch `Product screenshots refresh` after a captured surface changes or wait for its weekly run. It uses the openpost-bot GitHub App to open a review PR when images change. Review the images before merging.

## Native mobile README gallery

Run on macOS with Xcode 26.3, the iOS 26.2 runtime, Bun, CocoaPods, and Maestro 2.5.1 available:

```sh
bun install --frozen-lockfile
(cd apps/mobile && bun install --frozen-lockfile)
bun run capture:mobile-screenshots
```

The command creates an isolated iPhone 17 simulator, builds the native app, and uses Maestro to wait for each screen before capturing it. The fixture entry fixes sample content and the clock without contacting a live server. Production keeps `expo-router/entry`. The capture-only Metro config selects an ignored fixture shim without changing the shipping manifest. Stop any existing Metro server on port 8081 first.

Raw captures and diagnostics stay in `apps/mobile/artifacts/screenshots/`. The gallery renderer frames Today, Posts, Inbox, and Analytics in `assets/screenshots/mobile-gallery-{light,dark}.png`. Check the account picker and chart labels at phone width. All four show Today, Posts, Inbox, Analytics and the round Write button in the tab bar. The renderer also saves the framed calendar as `mobile-preview-{light,dark}.png`. It also writes each of the four framed phones alone without a label or shadow as `assets/screenshots/mobile-phone-{today,calendar,inbox,analytics}-{light,dark}.webp` for the marketing landing page, and the refresh workflow carries them alongside the gallery and preview PNGs. Refresh the README thread after changing that phone.

For local iteration with an already compiled simulator app, set `OPENPOST_SCREENSHOT_APP` to its absolute `.app` path. Native dependency changes require a fresh build.

The weekly refresh workflow captures the mobile gallery on macOS before framing the web screenshots. It opens the existing screenshot review PR when either set changes. Inspect every phone before merging. When the native capture fails, the run refreshes only the web screenshots and the next run tries the gallery again.
