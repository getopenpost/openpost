---
name: OpenPost
description: Calm publishing workspace with one warm accent, a dithered signature, semantic themes, and uniform shared chrome.
colors:
  primary: "oklch(0.5 0.165 45)"
  primary-dark-theme: "oklch(0.72 0.155 45)"
  canvas: "oklch(0.985 0.003 70)"
  canvas-dark: "oklch(0.16 0.008 70)"
  surface: "oklch(1 0 0)"
  surface-dark: "oklch(0.195 0.009 70)"
  ink: "oklch(0.2 0.012 70)"
  ink-dark: "oklch(0.94 0.003 70)"
  muted-ink: "oklch(0.5 0.015 70)"
  muted-ink-dark: "oklch(0.72 0.008 70)"
  border: "oklch(0.905 0.006 70)"
  border-dark: "oklch(0.28 0.011 70)"
  danger: "oklch(0.53 0.19 25)"
  danger-dark: "oklch(0.66 0.19 25)"
  success-ink: "oklch(0.37 0.09 155)"
  success-ink-dark: "oklch(0.82 0.11 155)"
typography:
  wordmark:
    fontFamily: "Manrope Variable, Manrope, system-ui, sans-serif"
    fontSize: "1rem"
    fontWeight: 600
    lineHeight: 1
    letterSpacing: "-0.02em"
  display:
    fontFamily: "Geist Variable, Geist, system-ui, sans-serif"
    fontSize: "clamp(2.25rem, 7vw, 3.75rem)"
    fontWeight: 600
    lineHeight: 1.04
    letterSpacing: "-0.025em"
  app-title:
    fontFamily: "Geist Variable, Geist, system-ui, sans-serif"
    fontSize: "1.5rem"
    fontWeight: 600
    lineHeight: 1.25
    letterSpacing: "-0.025em"
  body:
    fontFamily: "Geist Variable, Geist, system-ui, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.5
  metadata:
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace"
    fontSize: "0.8125rem"
    fontWeight: 500
    lineHeight: 1.5
  docs-table:
    fontFamily: "system-ui, sans-serif"
    fontSize: "0.92rem"
    fontWeight: 400
    lineHeight: 1.5
rounded:
  sm: "0.375rem"
  md: "0.5rem"
  lg: "0.75rem"
  media: "0.75rem"
  xl: "1rem"
spacing:
  xs: "0.25rem"
  sm: "0.5rem"
  md: "0.75rem"
  lg: "1rem"
  xl: "1.5rem"
  2xl: "2rem"
  3xl: "3rem"
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.surface}"
    typography: "{typography.body}"
    rounded: "{rounded.md}"
    padding: "0 0.75rem"
    height: "2.25rem"
  input:
    backgroundColor: "{colors.canvas}"
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    rounded: "{rounded.md}"
    padding: "0 0.75rem"
    height: "2.25rem"
  card:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.lg}"
    padding: "1rem"
---

# Design System: OpenPost

## Overview

**Default authenticated app theme: Dithered in Orange (`dither-orange`). Public entry pages, anonymous profiles, recovery, and documentation use it too. Marketing keeps its original public palette with Dither texture.**

`docs/specs/calm-ux.md` is the binding contract for shared grammar and navigation. Where this document and that contract differ, the contract wins.

OpenPost is a calm working environment for solo founders and creators who do not want to waste time, and it must still work for small teams and agencies. Each screen answers one question. Organizations without saved theme settings start with Workshop: warm paper or charcoal, Geist, soft dividers, and one dithered orange signal. Dither is the signature material that ties the product together, on focal and primary actions, charts, progress, skeletons, empty states, and brand moments. Saved organization and workspace choices take precedence. The built-in themes (Workshop, Moss, Studio, Iris, and Graphite) share one recipe and differ only in palette, so every built-in keeps the same structure and dither treatment. Organizations that need a different structure create their own theme. Marketing preserves its green, blue, and lilac public palette, with Dither as a restrained visual effect. Workshop is also the complete fallback and documentation reference.

The authenticated app stays focused and predictable. Marketing keeps its spacious public layout, colorful authored panels, shared neutral controls, and sparse Dither texture. Documentation uses Fumadocs with separate Guides, Self-hosting, and API reference navigation, sharing the product palette, assets, and direct voice. Every built-in family supports its declared schemes completely. When a family does not support the effective scheme, the complete Workshop scheme renders instead. Themes never mix token fragments.

**Key Characteristics:**

- Calm working layouts across theme families, with one job per screen.
- Thin structural borders and tonal layers instead of decorative shadows.
- One filled accent action per screen, carrying the dither signature. Selected navigation and view states are neutral. Semantic colors preserve status meaning.
- Compact app hierarchy with more spacious public and reading surfaces.
- Consistent page, loading, empty, notice, toast, and destructive patterns.

## Identity

The Converge symbol is the canonical OpenPost mark. Four equal rounded modules face one centered opening, expressing one workspace publishing outward. Preserve the exact supplied geometry: four-fold symmetry, even axis gaps, and a square footprint that remains legible at 16px. Do not redraw it as a pen, star, flower, window, or generic app grid.

Use the standalone mark when “OpenPost” is already written beside it or space is compact. Use the supplied outlined Manrope Semibold lockup for README, brand references, and static compositions that need the complete name. Transparent public marks use burnt orange `#B45309` on light backgrounds and peach-orange `#FD975D` on dark backgrounds. Public components use `ThemeImage` to follow the visitor's appearance choice; the authenticated app mark follows the active theme's `--action-focal` role. On Workshop Orange, use the reversed white lockup. “Your socials, on steroids.” is the approved brand headline; it is optional, never mandatory UI chrome.

README lockups keep the exact outlined wordmark and three solid Converge modules, while the bottom-left module dissolves outward and down-left through sparse square transparent gaps. The light and dark assets use the paired public mark colors; reversed and background-backed artwork keeps its existing treatment.

## Colors

The frontmatter tokens define the default app theme, Dithered in Orange. Built-in themes are a style worn in a color: `packages/ui/src/lib/themes/builtins/styles.ts` owns the five styles (neutrals, type, spacing, shape, and component recipes), and `colors.ts` owns the six colors, which replace only accent tokens (focal actions, links, selection, active navigation, and charts). Neutrals carry the interface and the warm accent stays scarce. Custom themes replace complete semantic roles rather than overriding isolated CSS values.

### Primary

- **Workshop Orange** (`#B74C05`; `primary`, `primary-dark-theme`): Primary actions, active destinations, focus accents, short identity lines, the Converge symbol, and selected navigation.

### Neutral

- **Warm Canvas** (`canvas`, `canvas-dark`): Page backgrounds and the base reading field.
- **Clean Surface** (`surface`, `surface-dark`): Cards, popovers, menus, and elevated tonal regions.
- **Carbon Ink** (`#302B28`; `ink`, `ink-dark`): Primary text and high-confidence icons.
- **Toolmark Gray** (`muted-ink`, `muted-ink-dark`): Supporting text, metadata, placeholders, and inactive navigation.
- **Hairline Warmth** (`border`, `border-dark`): Dividers, control boundaries, and low-contrast structure.
- **Failure Red** (`danger`, `danger-dark`): Destructive actions and genuine error state only.
- **Success Green** (`success-ink`, `success-ink-dark`): Confirmed success text and icons.

**The One Signal Rule.** The accent marks the next action, not decoration. Focal carries the accent and primary uses charcoal ink, so the accent stays the only colored fill on a screen. Selected navigation uses a faint accent tint in `navigation-active`. Every theme assigns the same semantic jobs to its own action, focus, and selection roles.

**The Complete Scheme Rule.** A supported scheme is incomplete until its contrast, borders, hover state, focus state, reduced-motion behavior, and browser surfaces work together. A single-scheme family is valid, but its unsupported scheme must fall back to complete Workshop rather than improvise an inversion.

## Public surfaces

Marketing keeps its warm public canvas, protected identity, green, blue, and lilac authored sections, and original shared button colors in both schemes. Dither is a sparse effect layer on authored panels, resources, and primary CTA surfaces, and a few small places on the landing page. Texture does not replace the public palette or change button backgrounds and foregrounds.

Dithered buttons use the same two-color Bayer treatment in the app, marketing, docs, and README. Use solid color at each end with a Bayer transition between them. Use a 16% label-ink tint by default and keep the cells at 2 CSS pixels. Native theme controls resolve a fixed ink and opacity around that default when an authored palette needs contrast correction. The texture pair stays between 1.18:1 and 1.8:1 contrast, a visual consistency range rather than an accessibility threshold. Text must meet 4.5:1 against both colors. Hover, focus, and press change coverage without increasing tint strength. Keep disabled buttons plain and hide decoration in forced-color mode. Dither and Workshop recovery focal actions stay flat, without a raised bottom edge.

The public palette lives in `apps/marketing/src/routes/layout.css`. Paired `marketing-lilac`, `marketing-mint`, and `marketing-blue` surface and ink tokens distinguish authored examples, editor panels, and the tour. `marketing-soft-ink` supports secondary display text; `marketing-section` separates neutral sections. The three tones are the coast’s own dusk, hill and sea, so a panel looks painted from the same box as the artwork; keep their chroma low. Each role has a deliberate light and dark value. These tokens belong to public compositions and do not change organization themes or authenticated app chrome.

The landing page is one component per section, composed in `apps/marketing/src/routes/+page.svelte`: the hero, the channel marks (`ChannelPile`), one update and its versions (`Versions`), the features (`Features`), the quotes, the open source panel, three plan cards and the short FAQ. It is one calm canvas with one orange action. Pictures, product screens and the channels' own marks carry the color, so sections never get their own colored background, and the engraved open source panel is the page's only dark one. `.landing-title` and `--landing-gap` in `+page.svelte` set the one heading size and the one distance between sections.

Headlines say plainly what the product does, in a sentence a person would say. Do not write slogans in pairs of short sentences, and do not end headings with a full stop. A section gets a headline and at most one sentence. Do not add a second demo or more copy above the tour. The GitHub star count sits beside the logo in the nav as one quiet pill. The large signup button is `TrialButton.svelte` on every page: its paper plane flies around it on hover, behind the words. Use its `focal` variant once per page, in the hero. Other large buttons use `marketing-cta`; text links are `marketing-link`; body copy is 16px or larger. Keep trial terms next to the first signup action. Every channel count comes from `availableChannelCount` in `_marketing.ts`, which leaves out channels tagged "Unavailable pending certification". Label illustrative data and keep product-tour videos linked rather than embedded. Agencies are a supported audience, not the primary one: the home page mentions them only on the Agency plan card, and `/agencies` carries the whole story.

The hero stands on a printed coast: morning in the light scheme, the same place at last light in the dark one (`Landscape.svelte`). Its horizon meets the top edge of the product window, so the sun comes up from behind the product and climbs as the page scrolls. The land then breaks into 2px Bayer cells and gives way to the page (`dissolve.ts`). Beyond that edge, dither stays small: the shared button texture, the bars of the analytics scene, the Dither look in the sample image editor, the pictures on the plan cards, the sample assistant while it thinks, and the hills that turn into the footer. No section gets a dithered background or border. Artwork is generated once, kept in `assets/marketing/` with its prompt beside it, and stays free of words, logos and faces. The pottery photos tell one story with the sample posts in `Versions`, which uses the shared `SocialPreview` cards.

One paper plane stands for a post across the page (`plane.ts`): it circles the headline and lands on the product window, then five of them carry the update to its networks. `Versions` holds the picture still on wide screens while the reader scrolls, and every frame follows from the scroll position, so scrolling back rewinds it. It never captures or slows the scroll. The open source sky draws one star trail for each GitHub star over the engraving (`sky.ts`), and the engraved sea below it ripples (`water.ts`). Local builds show a sample star count because they make no request to GitHub.

Feature cards explain one idea each with a small coded scene in `landing/tiles/`, standing on a stretch of the coast. They are illustrations with sample data in the product's own type, colors and controls, and are limited to things the product does. Prefer scenes that answer the pointer and the keyboard: drag a post, pick a comment, read a bar, scrub a video, move a title, approve a draft. The two editors get the widest scenes: a short video to scrub, and a picture whose title and sticker snap to guides. The workflow scene is a small canvas with one question that splits into two branches. Keep it to one sample with short node names and no controls besides Approve. The chats (`Assistants.svelte`) alternate between ChatGPT and Claude, each on its own paper, and only show steps the MCP tools or the assistant can do. The prompt is typed, the steps go from doing to done, and the answer arrives word by word. Keep the hero tour on real captures.

Between those moments the page stays calm: plain headings, flat cards, no motion on hover beyond links. Loops run only on screen. Without scripts or with reduced motion every section shows its finished state.

Sourced quotes are plain cards: the quote, then the author with a platform mark that links to the source. The landing page shows every quote in `_social-proof.ts`, on one still wall of uneven columns; phones start with five and open the rest on request. An avatar is the author's own profile picture from that platform, stored in `assets/marketing/people/`; without one the card shows their initial. Never invent avatars, counts or dates. The open source section links to GitHub, the self-hosting guide and Discord. `/agencies` walks through an agency week with the captured review page and members list. Public pages show the product only through captures from `tests/capture/product-screenshots.spec.ts` or live product components, never invented app screens. The landing page's feature scenes are the one exception. Capture paths are written out in full in `apps/marketing/src/routes/_captures.ts`, because the asset manifest check reads source for literal `/assets/` paths.

Plan cards open with a dithered picture that shows one window for each workspace and one dot for each person, then the name, the price and the button (`PlanCards.svelte`, shared with `/pricing`). Every page ends on the coast, whose hills break up along their own slopes into the footer (`FooterCoast.svelte`).

Inner pages open with a start-aligned title and the same coast at the right edge (`HeroCoast.svelte`, already inside `PageHero`). It breaks into cells toward the words and the content below, so nothing is set on top of it except solid cards such as a price, a map or a sample post. Below 900px it is not shown. Tool pages skip it: people come there to use the tool. Copy on public pages says “networks”; “Channels” stays as the navigation label and in URLs.

Public pages state a thing once. Do not stack disclaimers, footnotes or helper lines under headings, cards and buttons; if a caveat matters, it goes in the FAQ or behind a disclosure. `/pricing` is one title, the plan comparison table from `PricingShowcase.svelte` with the billing toggle, two disclosures for usage and billing detail, the FAQ and one self-hosting strip. Plan limits are a fair-use baseline, not a hard sales boundary: the table says so once and links to `/contact`, and no page should present them as a reason to upgrade. Every question list on a public page uses the shared `.faq-list` accordion in `layout.css` (plain `details` inside a `faq-list` wrapper, plus mark that turns into a close mark). Do not restyle `details` per page or fall back to the browser's disclosure triangle.

Documentation uses a quiet reading layout with a compact icon sidebar, persistent section navigation, and an optional table of contents. Guides lead with an action and keep body text to a readable measure. The homepage points straight to a first publication. Endpoint pages stay in the API section with generated examples and schemas. Workshop neutrals support both schemes; orange marks links, focus, and current navigation.

## Theme contract

Organization themes are versioned visual documents. They may control semantic colors, approved typography, density, spacing, shape, elevation, motion, shell recipes, component recipes, one complete icon pack, and decorative assets. They cannot change product structure, permissions, copy, data, provider truth, or app identity. App branding is a separate organization setting with policy-controlled workspace overrides; see `docs/development/app-branding.md`.

- Components declare intent such as `focal`, `primary`, `ordinary`, `quiet`, `destructive`, or `link`. They do not choose a brand color or theme family.
- `chart1` through `chart5` are categorical data colors. Every supported scheme keeps all five chromatic and visibly distinct against its chart surfaces; neutral gray is reserved for the aggregated "other" series. Charts also expose labels or tooltips so color is never the only identifier.
- Published revisions and built-in versions are complete and immutable. Drafts may be incomplete while editing, but runtime output may not.
- Web and native consume the same resolved semantic contract through platform renderers. Neither client reconstructs organization defaults, workspace overrides, locks, revisions, or fallback.
- Workspace name, avatar, and color remain workspace identity. The default Converge mark keeps its geometry and follows the active theme's focal color in the app. Explicit app-branding images keep their uploaded colors, aspect ratio, and light/dark variants. Provider marks, status meaning, media, and specialized editor glyphs retain their protected colors or geometry.
- Protected editor roles follow the active light or dark scheme. Protection preserves contrast, signal meaning, and authored output. It does not force dark chrome inside a light theme.
- Uploaded fonts are local static WOFF2 resources. The backend derives a validated TTF or OTF copy for native clients. Remote font and asset URLs are not theme values.
- Theme application is atomic. Fonts, icons, assets, and tokens are staged before one complete presentation replaces the prior workspace presentation.

## Typography

**Interface font:** Geist Variable for display, titles, and interface text, with system sans fallbacks. It carries Cyrillic; Japanese, Korean, and Chinese use system fallbacks. Manrope stays the wordmark face.

**Label/Mono Font:** the platform UI monospace stack

**Character:** Manrope is friendly and softly rounded, matching the Converge mark. Other families may select an approved local type recipe, while the app-scale hierarchy and readable measure stay fixed. Monospace is a functional accent for identifiers, timestamps, counts, tokens, handles, and queue data; it is not a general "technical" costume.

**Size floor:** `text-sm` (14px) is for controls and body; `text-xs` is 13px and the minimum outside editors. Dialogs, cards, popovers and menus use 14px body text (`--app-text-ui`). Editors set `data-density="editor"` and keep both at 12px. Avoid arbitrary sizes under 13px outside editors. Use sentence case, not uppercase tracked labels.

### Hierarchy

- **Wordmark** (`wordmark`): The resolved app display name beside its mark, defaulting to OpenPost and Converge, set at Semibold with restrained negative tracking.
- **Display** (`display`): Public hero and major campaign headings, with strong contrast and tight tracking.
- **App title** (`app-title`): Authenticated route `h1` headings through the shared page header.
- **Body** (`body`): Controls, app copy, descriptions, and most supporting text; long prose should stay near 65–75 characters per line.
- **Metadata** (`metadata`): Compact operational values whose shape matters, including IDs, counts, timestamps, and status details.
- **Docs table** (`docs-table`): A slightly enlarged reading step for dense reference tables.

**The Task Scale Rule.** App headings stay at the shared application scale. Large display typography belongs to persuasive or reading surfaces, not routine settings and workflow pages.

**The Data Earns Mono Rule.** Use monospace only when character alignment or literal values improve comprehension.

## Layout

The app uses a centered content column up to 68rem with 1rem mobile gutters, 1.5rem tablet gutters, and 2rem large-screen gutters. Theme density may adjust bounded internal gaps, but it cannot remove safe gutters or change route structure. Shared page containers establish the route rhythm. Page headers switch from stacked to split action layout through a 44rem container query so they respond to available content width rather than the viewport alone.

Public pages use a wider 78rem frame and larger responsive section spacing. Documentation keeps a reading-first column and conventional sidebar. Mobile app navigation respects safe-area insets, labels every tab, keeps New distinct, and leaves enough bottom clearance for content. Coarse-pointer controls have a minimum 44px target.

Use the established 4px spacing family, but vary it by hierarchy: tight within controls and metadata groups, moderate within sections, generous between major public-page ideas. Prefer `gap` for sibling relationships.

### OpenPost Image Editor

OpenPost Image Editor is an immersive, task-specific workspace inside OpenPost rather than a general design product. Its chrome uses the resolved semantic theme. The central pasteboard, page boundary, selection handles, transparency grid, and direct-manipulation glyphs use protected editor roles so authored work remains legible in every theme.

Desktop uses one header row with the File, Edit, Layer, Select, Tools, View, and Help menus inline beside the title, an eight-slot tool rail (Add, Select, Crop, Text, Shape, Draw, Eyedropper, View), an asset pane, one active canvas, Layers and Properties panes, and an ordered page strip. Save state is a quiet icon with a tooltip; agent connection is a dot on the assistant button. Rulers default off. Layer eye and lock controls appear on hover or focus, or when active, and always on coarse pointers. A selection carries its own small toolbar with at most five everyday actions for its kind, a duplicate, a delete, and a "…" that opens the shared layer menu; below 640px of canvas it docks to the top edge so it never covers the work. It hides while a layer moves; while words are typed it styles the selected ones. Properties keeps text content and everyday formatting together, with the finer text options, Transform, Layer, and Effects collapsed after them. The Add panel steps aside once something lands on the page. Each persistent side or bottom pane has an accessible resize seam and a stable reset size. Phones use the same document model with a short top bar with Undo, a horizontal bottom tool rail, one contextual sheet at a time, a full-height Layers sheet, a non-modal Properties sheet that leaves the canvas visible and interactive, and a collapsible page strip. Coarse-pointer actions remain at least 44px. Two-finger input pans or zooms the canvas; one-finger input transforms the selected layer.

Each tool family uses one rail button with an internal corner indicator. A click activates the remembered variant; clicking the active tool, right-clicking, or pressing ArrowDown or ArrowRight opens its attached menu. Do not add a separate narrow chevron target beside the rail. Expanded pages occupy the ordered thumbnail strip; collapsed pages use its compact status row. Both offer Add page and Duplicate page; every other page action lives in one menu shared by "…" and right-click. Tool options stay in one scrollable row, with essential actions first, so wrapping controls cannot expand across the artwork. The narrow-screen More menu uses the same command registry as desktop menus. Color keeps a live canvas above its non-modal control dock on phones. Desktop Color uses a compact Layers pane so grading controls receive the available height; Edit and Color retain separate pane sizes.

The DOM-based Layers tree and Properties controls are the accessible equivalents of direct canvas editing. Every persistent change runs through the command system, exposes undo and redo, and announces saves, conflicts, exports, uploads, camera state, and background-removal state. OpenPost Image Editor uses a scoped theme runtime; it does not copy another editor's CSS, generated utilities, or trade dress.

### OpenPost Video Editor

OpenPost Video Editor uses a four-zone editing model: one quiet header row at the top, where the project title opens its details and save state is an icon, a fixed tool rail with one full-height content pane on the left, one dominant preview in the center, and selection-specific inspector tabs on the right. The timeline begins beside the left content pane and owns playback position; its ruler is the seek control, so a second progress slider must not compete with it. Each persistent side or bottom pane has an accessible resize seam and a stable reset size. Semantic selection and focal roles mark the active family, property tab, playhead, and Export action. Waveforms, timeline state, canvas bounds, and media keep protected editor roles.

Editors share `editor-header.svelte`, and their start pages return to Studio. The Video Editor rail groups tools into Media, Text, Captions, Effects, Elements, and Library, with the assistant pinned at the bottom. Media filter, sort, and view options share one popover. Track headers use one 44px row. Keyframe and reset controls appear with their row, and authored keys stay visible. Phones use a bottom tab bar of Media, Text, Effects, Properties, and Timeline, with the preview always visible and panels in sheets. Recorder is one centered setup card with secondary settings under More options. Quick Cut keeps one source row above the preview, with mark, remove, keep, loop, and zoom in the transport row and Find clips in Cleanup. Placement hints appear inline in the timeline status during an active placement, never as floating coachmarks. Keep inspector settings contextual. Selection exposes Properties, Animation, Effects, and Transcript only where applicable. Properties leads with content, geometry, and audio gain; anchor, appearance, crop, playback, pitch, and advanced audio settings use named disclosures. Mark modified appearance, crop, and playback groups so their state remains visible when closed. Scene detection belongs in selected-clip actions. Phones replace both side panels with the bottom tab bar and one sheet while preserving the same timeline and project document. Quick Cut remains the explicit stream-copy path and Full Editor remains the composed edit path.

Video Editor property diamonds add or remove a key at the playhead. Fill the diamond only at an authored key, and keep animated properties accented between keys. Auto-key is a separate mode. Capture values before expressions and additive motion, in the property lane's units; inspectors display the current animated value and edit through the timeline actions.

Color gives its viewer and one active grading palette priority. Primaries, Curves, Qualifier, Windows, LUT, and Effects share the same named Clip or Sequence target. Keyframes replaces the active palette until closed. Scopes are optional; specialized effect filters only change which controls are shown. Keep comparison and auto-key controls available across palettes. Compact controls must remain complete at laptop sizes, with secondary settings disclosed or internally scrollable. Palette, scopes and Keyframes visibility persist per device as view state, never authored project data. Hidden scopes stop sampling; explicit color picking and Auto Balance can still capture a frame.

Playback stays direct in the preview bar; frame capture and in/out commands live in its always-available actions menu. Transcript setup leads with language and the captions action, keeps download size visible, and discloses engine settings and model storage. Existing transcripts keep generation setup collapsed; running jobs and errors stay visible. Canvas format presets change dimensions together through the existing undo owner, preserving frame rate and authored layer geometry.

Selected-object inspectors lead with the editable content. Text starts with words and font, while geometry and advanced settings follow. Corner pin stays closed unless active. Motion puts selected-layer controls before composition setup and applied animation before preset browsing. Text styles can apply to the selected text without inserting another item; the browser must show which operation its controls perform.

Shader backgrounds and image or logo effects use the existing searchable galleries. Tiles pair rendered thumbnails with short names and representative sample artwork. Gallery preview settings stay separate from authored defaults. Reuse shared inspector controls and show only settings relevant to the selected shader. Animated families follow sequence time, with speed and starting phase controls; zero speed holds a still frame. Static families omit motion controls.

Keep editor copy quiet. Use short labels, values, and direct actions in the default workspace; do not repeat the active tool as a panel heading or add routine reassurance below self-explanatory controls. Reserve inline prose for errors, permissions, destructive consequences, required attribution, and limitations that change what the creator can do. Put optional technical detail in a tooltip or disclosure.

Editor panes must shrink within the window and scroll their own content. Timeline marker details, mixer, and beat controls share a bounded scrolling area that leaves the tracks and overview reachable.

Fade handles appear only on selected, editable clips. New generated captions and imported subtitles start above video in compact rows. Track names expose a drag grip; reordering previews locally, commits once on drop, and cancels with Escape. Keyboard reordering remains available.

Video clips retain embedded audio by default. Detach audio in the clip menu creates a linked audio row and silences the video's embedded audio. Link and unlink control editing together, independently of which clip plays the sound. Recordings keep microphone audio with the camera, or with the screen when the camera is off.

The timeline uses a hybrid track model. The ordered primary sequence and project-wide markers remain semantic rails. Visual, audio, and caption rows render from the document's actual track arrays, so multiple tracks stay distinct and empty categories do not consume permanent lanes. Items on one track cannot overlap unless an explicit transition owns the shared interval; use another track for intentional compositing.

## Elevation & Depth

The Dithered style is flat by default. Its surfaces separate through warm tonal changes, hairline borders, and restrained rings. Other families may select a bounded elevation recipe, but resting hierarchy must remain clear and temporary layers must remain distinguishable.

Modal backdrops darken the page in both schemes. Keep the scrim independent of text colors so dark mode never turns it white.

### Shadow Vocabulary

- **Focal action:** a small, low-blur shadow that keeps a floating or circular primary action legible over content.
- **Temporary layer:** a restrained menu or dialog shadow paired with a clear border.

**The Legible Depth Rule.** A resting surface proves its hierarchy through a coherent combination of tone, border, spacing, or elevation. Themes must not stack unrelated depth cues or let decoration obscure focus and state.

## Shapes

The Dithered style uses an 8px base corner, 6px controls, 12px cards, and 12px prominent media. Theme recipes may vary bounded control and container shapes while keeping hit targets and state legible. Pills and full circles remain intentional shapes for compact controls, statuses, avatars, and focal actions, not a universal card treatment.

## Components

### Dither material

Dither is OpenPost's signature and the one texture across the product. Never remove it from the surfaces below without an explicit brand decision.

The Dithered style applies it to focal and primary buttons, chart fills, progress, skeletons, empty-state halos, and brand moments. In the app, ordinary buttons rest plain and show the texture on hover and press, and `--dither-button-start` in `apps/web/src/routes/layout.css` keeps every button ramp under its label. Marketing, docs, and native keep the texture on ordinary buttons. Quiet buttons and tool buttons inside editors stay plain. The Orange focal accent is `oklch(0.5 0.165 45)` in light and `oklch(0.72 0.155 45)` in dark, which keeps text at 4.5:1 over the texture.

Ordered Bayer textures sit behind button labels, along card bottoms, inside chart bars, and over shared skeletons and progress fills. Text, focus rings, and chart value boundaries stay solid. Charts retain semantic series colors, labels, and keyboard interaction. Forced-colors mode removes visible decoration. Native clients use the same palette and shape tokens with the shared Bayer renderer.

Use one dither motif per focal area. The homepage has one, where its landscape dissolves into the page. Account screens use rings around the OpenPost mark, and What’s New uses a sunset over a perspective grid. Keep decoration clear of labels and custom logos. On working surfaces, use texture to show state, such as a file entering the upload area. Use static masks when motion adds no information.

Shared empty states place a static dithered halo in a 176px by 88px symbol area (120px by 64px at `sm`) behind a 44px icon tile. The field is decorative and hidden from assistive technology. Progress meters use the theme's small corner radius, while loading previews use the real Skeleton and ProgressMeter components. Existing reduced-motion behavior stays intact.

`@openpost/dither` owns the Bayer thresholds, native-resolution SVG masks, and DOM lifecycle for Svelte and React. Every surface uses 2 CSS pixel cells. Buttons raise density on hover, keyboard focus, and press while keeping their two colors fixed; animation stops when settled and snaps with reduced motion. Preserve the Dither Kit source attribution in the package `NOTICE.md`. Marketing panels and the documentation app link share this renderer while retaining their palettes. Native filled actions and icon buttons use the DOM-free `@openpost/dither/paint` renderer, with 2-point Bayer cells, 160ms interaction transitions, and no idle animation. Native material endpoints stay between 1.18:1 and 1.8:1, with labels at 4.5:1 across rest and press.

Native content sections sit directly on the canvas, separated by spacing or a hairline. Reserve framed surfaces for isolated states, previews, and attachments. The native calendar pairs a compact month with the selected day’s time-ordered agenda. Month controls stack on narrow screens and at larger text sizes. The seven-column date grid keeps targets at least 44 points and scrolls horizontally when the width or enlarged text needs it; primary actions retain 48-point targets. Native tabs share one header row that names the workspace and switches it, without the app name, repeated page titles or introductory copy. Lists of posts use one line for time, status and networks, with the picture at the end of the row. A tab shows at most two rows of controls before its content. Capture, writing, and chart panels carry static Bayer texture. Native ordinary and icon buttons rest plain, as on the web. iOS display text lets Dynamic Type choose the line box at enlarged sizes.

Dither buttons ease their pixel gradient on hover, keyboard focus, and press. Chart inspection emphasizes the selected day while preserving solid value boundaries and readable series labels. Tooltips stay within the visible chart viewport and dismiss with Escape. Motion uses the shared theme timings and reduced-motion rules.

People make themes on ui.openpo.st (`apps/ui-site`), beside every component and the app's own pages with sample data. Someone can keep several themes there and switch between them. Basics sets a preset, one brand color, background, fonts, corners and spacing; a brand color recolors links, selection and charts with it and moves to the nearest shade that can be read. Details sets single colors, text, shape and the look of each component, and offers only choices that can be seen. The app imports the result and assigns it. The Dither gradient component supports horizontal and vertical fades, with an optional second color.

Custom Dither button recipes must meet the text and texture contrast ranges in every interaction state. Stored palettes remain available for editing when decorative contrast rules tighten; imports, saves, and publishing enforce the current range. Theme previews block interaction with `inert` so sample controls retain their normal appearance.

### Buttons

- **Shape:** Compact medium corners with a 36px desktop height and 44px coarse-pointer target.
- **Focal:** The strongest theme action treatment, used for one clear next action on a screen. The sidebar New post counts, so most pages use outline or ghost for their own actions.
- **Primary / Ordinary / Quiet:** Decrease emphasis without changing the action's meaning. A neutral ordinary action must remain distinct from a focal action.
- **Hover / Focus:** Use the theme's complete state recipe, retain a visible semantic focus ring, and keep motion compatible with reduced-motion preferences.
- **Secondary / Outline / Ghost:** Use tonal fill, a full hairline border, or hover-only fill according to hierarchy. Destructive buttons use a quiet red tint until interaction.

### Chips

- **Style:** Compact medium corners, secondary tonal fill, full border only when needed for separation, and short labels.
- **State:** Selected chips use semantic foreground contrast and a meaningful state change rather than color alone.

### Cards / Containers

- **Corner Style:** Gently rounded large corners.
- **Background:** Clean Surface over Warm Canvas.
- **Shadow Strategy:** Flat at rest; use a subtle full ring or border for structure.
- **Internal Padding:** Usually 12–16px, increasing only when the content hierarchy needs it.

### Inputs / Fields

- **Style:** One size scale in `field-styles.ts`, where height, text, padding and corners belong together. `default` is 36px with 14px text and 12px padding, `sm` 32px with 14px and 10px, and `xs` 24px with 12px text, 6px padding and 5px corners for editor panels. `default` and `sm` line up with the Button of the same name. Touch screens get 44px and 16px text at every size. Choose with the `size` prop, never with height or text classes. Input, Select, Combobox, InputGroup and the colour field share the `--field*` border, fill and states.
- **Focus:** Semantic border plus a visible 2px ring.
- **Error / Disabled:** Error uses Failure Red border and ring; disabled controls retain legible text while clearly reducing emphasis.
- **Implementation:** Use the shared Shadcn-svelte `Input`, `Textarea`, `Select`/`AppSelect`, `Checkbox`, `Switch`, `RadioGroup`, `Slider`, and related primitives in the app, public OpenPost Image Editor, and marketing tools. Native controls belong only inside those shared implementations.
- **Authored colors:** Use the shared brand-aware `ColorPicker`: one field for saturation and brightness, a hue strip, and exact hex, RGB, and HSL values. Keep canvas sampling, grading wheels, CSS color expressions, and provider-defined color categories in their specialized controls.
- **Embedded editors:** When a parent surface owns the complete boundary, the shared `Textarea` may use `unstyled` so default field chrome does not leak into the editor. The text-and-thread composer and media alt-text overlay are intentional examples; ordinary forms keep the default treatment.

### Navigation

The app sidebar runs logo, workspace switcher, notifications, and New post, then Posts, Inbox, Analytics, then Ideas, Studio, Media, Automations, with Accounts, Settings, and profile in the footer. There is no desktop More menu. Phones use Posts, New, Inbox, and More, all labelled. `/` stays the composer URL; app entry follows the device landing preference. Settings uses a left rail grouped into You, Workspace, Plan, and a collapsed Advanced. Desktop sidebars, public top navigation, and mobile bottom navigation share compact labels and a clear active state. Active app navigation uses the theme's selected recipe; public navigation stays quiet until hover. Mobile labels remain readable without horizontal overflow, and menus must render above drawers and sheets.

The marketing desktop header uses the shared Shadcn-svelte `NavigationMenu` for direct links and grouped resources. Its mobile header stays a compact disclosure menu with 44px targets rather than forcing desktop flyouts into a phone viewport.

### Shared Page Chrome

Authenticated routes use `PageContainer`, `PageHeader`, `SectionHeader`, and content-shaped `PageLoading` recipes. Page titles equal their navigation label, and descriptions appear only to report state. Tabs have one idiom: shared `Tabs` for in-page views and `PageTabs` for route tabs, both on the theme recipe and on one full-width row that search and filters may join. A segmented switch is only for two or three representations of the same data, such as List, Grid, and Calendar. `Disclosure` owns expandable sections. Refresh is icon-only with a tooltip. `InlineNotice` replaces content that could not load or sits with its own form; every other message, including failed refreshes and connection state, is a toast, so nothing pushes the page down. Empty, notice, toast, error, and destructive-confirmation states use the shared primitives so hierarchy and feedback do not drift between routes.

### Recovery states

Recovery pages lead with a short heading, a brief explanation, and one primary action to continue. Keep optional help as a quiet secondary link and truthful status as small metadata. Public missing pages pair the copy with the shared transparent folded-paper artwork, placed above the copy on narrow screens.

Use the shared recovery layout and semantic action roles across framework and static pages. Static actions preserve the shared Bayer geometry and hover, keyboard focus, and press density, with 44px targets, visible focus, and reduced-motion behavior. Offline recovery uses the compact text-only layout, stays self-contained, and retains localized reassurance about saved local projects.

## Do's and Don'ts

### Do:

- **Do** reuse semantic theme variables and verify every change in light and dark.
- **Do** keep the focal treatment rare enough that the next action remains obvious, and keep Dither on the surfaces it belongs to.
- **Do** use shared page and feedback primitives before creating route-specific chrome.
- **Do** preserve touch targets, safe areas, responsive overflow, keyboard focus, and reduced-motion behavior.
- **Do** keep provider state and operational outcomes compact but explicit.

### Don't:

- **Don't** turn routine app pages into spacious marketing compositions.
- **Don't** use gradient text, glow-heavy dark UI, decorative glass panels, decorative charts, or generic card grids. A theme may use a declared material effect only when it serves its chosen world and preserves contrast.
- **Don't** wrap every group in another card or nest cards when spacing and a divider would express the hierarchy.
- **Don't** use monospace, uppercase, badges, or a theme's focal color as decoration.
- **Don't** create one-off loading, empty, success, error, or destructive patterns when a shared primitive exists.

Documentation uses neutral white and charcoal reading surfaces with muted blue links. Orange stays in the product mark.

App page titles use the theme’s typeface, weight, and tracking with `data-app-title`, at 1.5rem and a 1.25 line height, without an icon. List and Calendar share the Posts header and view switch in page navigation. Narrow Calendar layouts keep a compact month or week date picker with the selected day's posts below it; List owns status tabs, search, and recovery. Calendar's secondary workspace, platform, and status filters sit behind Filters. Public profiles use the viewer’s saved Workspace theme after direct navigation or reload, and Calm for anonymous visits. Activity intensity derives from the active primary color.

### Social sharing images

OG cards use 1200 × 630 compositions designed to read at 320px wide. The landing card uses original generated paper artwork from `assets/brand/social/`. Other cards pair a large Geist Semibold title with one 304px topic symbol on a full-height mint, blue, or lilac panel. Keep the Converge mark and Manrope wordmark. Documentation uses the Workshop charcoal canvas, pale text, and a section label. Provider logos retain their colors on light panels. Avoid outer frames, small icon tiles, decorative dots, repeated descriptions, and truncated titles. The renderer and generation workflow belong to `scripts/social-images/render.mjs` and `packages/social-images/README.md`.

## Shared UI ownership

`packages/ui` owns the reusable Svelte primitives, theme catalogue, icons and CSS recipes. OpenPost web and marketing consume its workspace exports. Standalone Svelte apps consume versioned packages or compiled package archives. UI labels use per-tree message context, with English defaults. Docs map Fumadocs roles to the package’s framework-neutral `tokens.css`; mobile generates native manifests from the same built-in theme catalogue and retains its native controls.
