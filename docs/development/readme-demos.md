# Refresh the README demos

The README opens with a [two-post thread](./screenshots.md#refresh-the-readme-thread) and shows two smaller editor demos. The docs also use the publishing video. From the repository root, with the project
development environment active, run them against the local browser-test app:

```sh
timeout 600 bun run capture:product-demos
```

This builds the frontend, starts an isolated test server, creates disposable users,
and records the scenarios in `tests/capture/product-demos.spec.ts`, `product-demo-image.ts`, and
`product-demo-video.ts`. Each scene declares its caption, browser actions, total
`seconds`, and final `hold` in milliseconds. Edit those scenes to change the story.
The fixture data is shared with product stills through
`tests/app/product-capture-fixtures.ts`.

The accounts, provider capabilities, schedule response, analytics and inbox are
sample data. Meme rendering, image editing, video editing and the scheduling
celebration use the application UI. These recordings do not prove provider approval
or live publishing. No social account credentials are needed.

## Outputs and limits

Raw WebM recordings, lossless PNG frames, encoding intermediates and the exported
thumbnail go into ignored `tmp/product-demos/`. The encoder writes the three README GIFs,
matching MP4 videos and WebVTT captions to `assets/demos/`, plus a WebP still for each
editor demo. A scene marked `still: true` supplies that still; it is the README's
reduced-motion image for the demo. Pass demo names to re-encode only those clips.
Each GIF must stay below 2,000,000 bytes. The encoding command fails
when a clip exceeds that budget. Check the entire loop before keeping its output.

```sh
# Re-encode existing footage without running the browser again.
timeout 600 bun scripts/encode-product-demos.mjs
```

The publishing GIF keeps the original 1280px width. The editor demos use 768px, because real
photos and footage cost far more bytes than interface pixels. Each clip has one palette.
Publishing uses 8 frames per second, the video edit 6, and the photo edit 5. Palettes
use 80 to 128 colors, with per-clip settings in `scripts/encode-product-demos.mjs`.
The browser captures PNG frames with timestamps, preserving unchanged pixels for
GIF compression. The recorder fits each scene's actions into its allotted time
and preserves a separate reading pause. GIF and MP4 exports use the same timeline,
so browser or machine speed does not set the playback pace. The raw WebM keeps the
original capture timing.

Captions use the repository's Geist font in a band below the app. Keep them short
and readable when the README scales down on a phone. They must not cover editor
controls or the timeline. Gifsicle removes redundant pixels without further
quality loss. Cut idle time and unnecessary steps before reducing resolution.

The captured app uses its default theme, Dithered in Orange, and Geist font. Reach the editors through
Studio, and keep scripted actions aligned with the editor rail, inspector tabs,
and timeline menus rather than bypassing them. After a UI change, refresh the
reduced-motion stills and their optimized WebP versions as well:

```sh
timeout 600 bun run capture:product-screenshots
```

That command also updates the shared public asset copies. Inspect the stills
alongside the demos. Leave local screenshots uncommitted and use the
[refresh workflow](screenshots.md#scheduled-drift-check) for the final stills.

Keep the editor demos side by side where space allows and let them wrap on phones. Each demo uses one still-image
source with only `(prefers-reduced-motion: reduce)`. GitHub rewrites color-scheme
queries to match its selected theme and drops other conditions in the same query,
which can replace an animated demo with a still even when motion is enabled.
Verify playback while signed in with an explicit GitHub theme, as well as signed out.
The README also links each demo
to the relevant product. Keep useful alt text and verify the README on desktop and
at 390px and 320px widths in both schemes.

## Tool choice

[Playwright's Screencast API](https://playwright.dev/docs/api/class-screencast) records
chosen sections of a flow and renders an animated pointer. OpenPost already uses
Playwright 1.61, so no recorder dependency or separate application is needed.
[FFmpeg](https://ffmpeg.org/ffmpeg-filters.html#palettegen) supplies palette generation
and GIF encoding. [Gifsicle](https://www.lcdf.org/gifsicle/) optimizes the result.
Both tools come from the project Devenv environment.

The photo scenario turns a CC0 night photo of Lisbon's tram 28 into an Instagram
portrait post: it frames the photo with drag handles, grades it with the Color
sliders and flips Before and After, cuts out the tram on an aligned copy, sets the title LISBOA in Anton
behind the cutout, adds a kicker line, and exports. Anton is uploaded as a brand
font.

The video scenario cuts four short CC BY Lisbon clips to an original 120 BPM track:
it trims each shot's head, detects beats and syncs the cuts to them, adds Light leak
burn, Lens warp zoom and Dip to color transitions, a Cinematic title with Cascade and
Blur out motion, and a Warm look with a vignette on an adjustment layer, then plays
it back. Trimming each head leaves footage before every cut for the transitions.
GIFs and screen-capture MP4s are silent; the project includes the music track.

Keep the credits in the README source comment beside the demos. List each source,
edit, and license in `tests/app/fixtures/product-demos/README.md`.

Other tools considered on 6 October 2026:

- [programatic-demo](https://github.com/ashrafchowdury/programatic-demo) adds automatic
  zooms and a Remotion camera to declarative Playwright flows. It fits longer launch
  films, but adds a render pipeline these README loops do not need.
- [VHS](https://github.com/charmbracelet/vhs) is declarative and exports GIFs, but is
  designed for terminal demos.
- [OpenScreen](https://getopenscreen.com/alternatives/screen-studio/) is an option for
  manually recorded walkthroughs. Scripted browser flows fit repeatable README
  updates better.

Keep the scenes and compression settings in this repository. A separate recorder
project is unnecessary while maintained tools cover the capture requirements.
