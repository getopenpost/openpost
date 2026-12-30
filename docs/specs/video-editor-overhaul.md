# Video Editor overhaul

Status: approved by the owner on 2026-11-28. This spec is the contract for the Video Editor overhaul. It supersedes `docs/specs/freecut-parity-audit.md` (deleted) and the separate-editor parts of `docs/specs/video-editors-rebuild.md`. FreeCut compatibility is no longer a goal. FreeCut, Resolve, Premiere, VEGAS and Final Cut are references to learn from, not targets to match.

The owner wants one fast, calm editor that a solo founder can use without being overwhelmed, and that AI agents can drive at volume. Every decision below serves those two users.

## Principles

1. **One editor.** Quick Cut merges into the Video Editor. There is one timeline implementation, one keyframe editor, one gallery, one control row and one export flow.
2. **Calm by default, power on demand.** The default screen shows media, preview, inspector and timeline, with one filled action (Export). Expert surfaces (Color page, keyframe editor, mixer) open in place when asked for and close with Esc.
3. **The same action layer for everyone.** Every edit is a registered command with an id, label, shortcut, scope, `enabled` reason and `run`. Menus, toolbar buttons, shortcuts, the inspector and agent operations (MCP and the built-in Assistant) all call the registry. No surface reimplements an edit.
4. **Fast is a feature.** The playhead never drives deep reactive updates. Scrubbing always shows frames. Panels mount lazily. Performance budgets below are acceptance criteria, not goals.
5. **Feedback sits next to its cause.** Errors and warnings appear inline at the control, clip, media card or dialog that produced them. Toasts are only for completed actions, bottom right above the inspector, with Undo when it applies. Users never see raw exception text.
6. **Prune what does not serve solo founders or agents.** See the prune list. When in doubt, remove the surface and keep the capability only if an agent or a common workflow needs it.

## Layout

```
+---------------------------------------------------------------------------------------+
| <  Title v   [status chip]                                     Undo Redo   [Export v] |
+----+--------------+----------------------------------------------+--------------------+
|rail| Panel        |                                              | Inspector          |
|    | (fraction,   |              Program preview                 | (fraction,         |
|    |  260-420)    |      transport  |< < > >|  timecode   Fit     |  280-400)          |
+----+--------------+----------------------------------------------+--------------------+
| Timeline toolbar (one row)                                                           |
| V2 ...                                                                                |
| V1 ...                                                                                |
| A1 ...                                                                                |
+---------------------------------------------------------------------------------------+
```

- **Header.** Back, project title (opens the project menu: rename, project settings, version history, duplicate, export project file, send to OpenPost, keyboard shortcuts `?`, editor settings, feedback), one status chip (save state, background tasks with progress, agent presence only when an agent is attached), Undo, Redo, Export. No other header buttons. The 22-row "More actions" menu goes away.
- **Pages.** Edit is the editor. The Color page opens from the inspector ("Open color page"), the project menu or Alt+2, and returns with Esc or "Back to edit". The Motion workspace is removed as a page: compositions open as nested sequence tabs in the Edit timeline, edited with the same tracks and the shared keyframe editor.
- **Rail.** Media, Text, Speech, Effects (Effects and Transitions as two tabs), Elements (one scrolling gallery with section chips: Shapes, Backgrounds, Stickers, Animations, Timers). The Assistant is not in the rail: its button is in the header and its chat opens at the inline end, the same as in the Image Editor. Library is not a destination; favourites and saved items appear as a filter and a section inside each gallery. Clicking the active rail item collapses the panel.
- **Sizing.** Side panels and timeline height are stored as fractions per width bucket (`<1366`, `1366-1919`, `>=1920`) with min and max pixel bounds. At 1280x800 the preview stays at least 40% of the window width. Nothing in the header, transport or timeline toolbar hides behind an overflow menu at 1280 wide or more.
- **New projects** start with V1 and A1. V1 is the bottom video track, numbers grow upward for video and downward for audio, as in every NLE.

## Shared components (editor kit)

All editor surfaces use these. Build them in `apps/web/src/lib/components/editor-density/` (extend what exists) and theme them only with editor tokens, never literal colors.

- **Control row (28px):** sentence-case label (13px editor density, truncates with tooltip), optional slider, scrub field with unit inside (drag the label or field to scrub; arrows step; Shift x10; Alt x0.1; Enter commits; Esc cancels), keyframe diamond only for animatable values, reset arrow shown only when the value differs from its default. Enums of up to 4 options use a segmented control, longer ones a select. Booleans use a switch at the right edge. Colors use the shared color picker with brand colors first.
- **One undo entry per gesture.** Live preview while dragging, one commit on release.
- **Section:** sentence-case header, collapsible, remembers its state per section id, does not mount children while collapsed. One-line summary when collapsed ("Brightness +0.2, Vignette").
- **Tabs:** one underline tab idiom. A segmented control only for two or three views of the same data.
- **Popover and menu:** portalled to the body with collision flipping. Never clipped by a scroll container. Esc closes and restores focus.
- **Gallery:** one component for every browser (effects, transitions, text styles, motion presets, shapes, backgrounds, stickers, Lottie, timers, stock, scenes, library). Search, one filter popover, poster thumbnails, one live preview on hover or focus (on the selected clip's frame when possible), favourite star, keyboard navigation, virtualization over 200 items, skeleton, empty state with one action, inline error with Retry. Click applies to the selection when the asset supports it, otherwise inserts at the playhead on the first free track; drag inserts at the drop point. The tooltip says which.
- **Inline notice, empty state, status chip:** as in `docs/specs/calm-ux.md`.
- **Errors module:** one `toUserMessage(error, context)` with translated messages. One `isAbortError`. No `err instanceof Error ? err.message` in UI code.

## Inspector

- Header: type icon, editable name, visibility toggle, overflow (copy attributes, paste attributes, reset all, save as style, delete).
- Two tabs: **Edit** (default) and **Animate**. Effects is a section inside Edit. Speech work happens in the Speech panel, not the inspector.
- One `inspectorSections(item, selection)` manifest returns ordered sections with tier `essential | more | advanced`. Essentials are open, More collapsed with a summary, Advanced is one drawer. The agent `item_inspect` operation reads the same manifest.
- Multi-selection writes every compatible item and shows "Showing settings shared by N clips". Values that differ show "Mixed".
- **Enhance voice:** one switch plus Strength on speech audio. It lowers room noise without gating it, repairs mouth clicks, evens out sentences, sets a voice EQ and normalizes loudness (-14 LUFS integrated, -1 dBTP limiter). The detailed EQ and effects stay under More.
- Every video track that carries audio gets a mixer strip.

## Timeline

- One toolbar row: sequence switcher, tools (Select V, Blade C, "Trim tools" for Slip Y, Slide U, Rate stretch R), split, ripple delete, snap, linked selection, markers, then right-aligned beat markers, mixer, keyframes, zoom out, slider, zoom in, Fit. The active tool shows a hint chip ("Blade: click a clip to cut. Esc").
- Smart trim zones (FreeCut `smart-trim-zones.ts`, MIT): pointer position on a clip edge chooses trim, ripple or roll without switching tools.
- Track header: V1/A1 badge (click toggles target for place, paste and source edits), editable name, always-visible state icons (eye or mute, solo, lock), dimmed and dithered clips when hidden or muted, "..." menu for height, add, delete, group. No bare clip counts.
- One placement rule for click, drag, source monitor and agent inserts: targeted track first, then V1 for video, stacking upward only when the range is occupied.
- **+** on a media card adds visual clips in a row: when a clip already starts at the playhead on the targeted track, the new one follows the last clip there. "Add at playhead" and agent inserts keep the exact frame.
- While the timeline is empty, the frame offers Choose files and Record, and files chosen or dropped there are placed in order.
- Left and Right step one frame unless a clip is focused for keyboard moving (explicit mode with a visible hint).
- The first placement zooms to fit. Fit is one click.
- Waveforms draw in the audio half of a combined clip, never over the filmstrip.
- Scrubbing uses the single-flight scrubber (`preview/video-scrubber.ts`): at most one seek in flight, always render the latest requested frame.

## Keyframes and motion

- One `KeyframeEditor` (sheet, graph, split) used by Edit, Color and nested compositions. One store, one easing picker, theme tokens only.
- Easing vocabulary: 12 named curves (Linear, Hold, Smooth, Ease in, Ease out, Snappy, Anticipate, Overshoot, Gentle spring, Bouncy spring, Snappy spring, Wobbly spring), "Custom curve" and saved curves. The easing popover is a portalled 4x3 thumbnail grid. Agents use the same names.
- Motion presets and text motion presets stay. Published controls become **Template fields** and get first-class agent operations.

## Color page

Viewer with a resizable scopes column; a full-width clip navigator (tiles sized by duration, graded thumbnails, scrubbable playhead, markers); one dock header (target, labelled palette tabs, Copy grade, Paste grade, Looks, Keyframes toggle); dock body with controls on the left and the shared keyframe editor on the right when toggled. No scrolling at 1440x900. Scopes never read back the preview on the main thread when GPU scopes are active. Grade thumbnails render on commit, not per drag.

## Export

- Export opens one 720px dialog (single column under 640px):
  - Header: "Export" and a sequence picker when there is more than one sequence.
  - A full-width path banner, recomputed live: "Instant export · no re-encoding · about 0.4 s"; "Instant video · audio re-encoded because of the music track"; or "Full render · about 12 s" with up to three reasons, each with a one-click fix (Snap cuts to keyframes, Close gap, Use source size, Show on timeline).
  - Left column: type `Video | Audio | Frames`, a range card (whole timeline, In/Out, selected clips) and a file name field.
  - Right column: outcome presets (Best quality, Recommended, Small file, plus Vertical on vertical canvases; "Same as source" when instant applies) and "Change format" (container, codec named H.264/HEVC/VP9/AV1 with availability, quality, resolution). A captions row (Burn in, SRT file, Embedded track, Off) appears only when captions exist; chapters only when markers exist.
  - A preflight checklist below the left column.
  - Footer: Close, "Use in a post" (exports then uploads to Workspace Media), Export (primary, queues and closes).
  - Progress continues in a header pill. The success toast offers Download, Use in a post and Open. Previous exports and the queue live in a header popover, not a second header button. Audio encoders are probed in preflight, so a format that cannot encode (MP3 today) is never offered as ready.
- **Instant export** (merged Quick Cut engine): when the timeline is a sequence of unmodified cuts from compatible sources, copy packets instead of re-encoding. The eligibility rules, smart cut constraints and verification gate are in "Instant export" below. Exports always say which path ran and record it.
- Agents get the same preflight and options (`export_preflight`, options on `export_start`, `destination: "workspace_media"`, `render_path` in results).

## Instant export

Evaluated per export range. Every failed rule yields a blocker with an item id and plain-language reason, shown in the export card and returned to agents.

The planner lives in `apps/web/src/lib/video-editor/export/instant-plan.ts` and returns `{ kind: 'instant' | 'instant-video' | 'render', parts, blockers }` with typed blockers `{ code, itemIds, frame?, fix? }`. `render-export.ts` executes the plan it is given, so the dialog and the renderer never disagree. Packet copy streams to the export target (no in-memory 2 GB limit). The full design is in the export audit recorded with this overhaul.

1. Output gates: output size, fps and codec match the sources (the format defaults to "Same as source" when instant applies); subtitles are off, sidecar or embedded (never burned); master volume 0 dB; no bus EQ or loudness normalization.
2. Layout: exactly one visible, unmuted visual track has clips in the range, end to end without gaps (a gap is a blocker with the fix "Close gap"); every clip is a video item; consecutive clips contiguous in the same source merge into one packet range. Text, image, shape, adjustment, Lottie, timer, sticker or background items are blockers naming the item. Audio from another file (a music bed) or slipped audio does not block the video: the plan becomes `instant-video` and only audio is encoded. A disabled clip (new timeline flag, Shift+E) is skipped and does not break eligibility.
3. Unmodified clips: speed 1 without ramps or reverse, identity transform, no crop, corner pin, fades, effects, blend, keyframes, motion presets or text motion; audio at unity without EQ, pitch, effects or fades; no transitions.
4. Cross-clip compatibility: same codec, coded size, fps, rotation, color tags and decoder configuration (identical avcC/hvcC/AV1 config bytes) across sources; same audio track layout, codec, rate and channels.
5. Boundaries: a cut on a keyframe is copied. A cut off a keyframe is copied from the previous keyframe only when the user chose "Fast cuts (may start up to N s early)"; otherwise it requires a correct smart cut or a full render. Smart cut is allowed only when the re-encoded head carries in-band parameter sets compatible with the copied tail (H.264/HEVC `avc3`/`hev1` style with the source SPS/PPS re-sent before the copied keyframe, or VP8/VP9 where keyframes are self-contained) and passes the decode verification gate. Until then it stays disabled. An out-point in a stream with reordered frames (B-frames) must be a decode-order cut, where every frame shown before the cut is decoded before every frame after it; otherwise it is an `out-point` blocker with snaps to the nearest cuts (at most two frames away), and fast cuts extend it to the next one. Copying up to an arbitrary out-point would either drop the last frames or show a frame from after the cut.
6. Reporting: "Instant (copied)", "Instant with 3 smart cuts (0.4 s re-encoded)" or "Full render: reason". Audio keeps its source codec (never silently Opus in MP4).
7. Verification gate: CI decodes every instant output with ffmpeg (`-v error -f null`) and asserts the frame count for H.264 MP4 with B-frames, VP9 WebM, a non-keyframe cut and a multi-source join.

### Rendered exports that keep source pictures

A plan of kind `render` does not encode every frame. `media/splice-job.ts` probes the sources, and `export/splice-plan.ts` divides the range into pieces that are either copied or rendered. Instant export still comes first.

1. A stretch is copied while the topmost clip that is not a small cover fills the frame unmodified, at output size, opaque, and has no effect, mask, grade, transition or fade in that frame. Any unknown field on an item (or its transform or crop) forces a render (`export/item-safety.ts`), so future visual features such as hidden regions or stabilisation can never silently bypass rendering. Small covers are text, captions, timers, shapes and images without effects, rotation or blending (`media/picture-layers.ts`). The planner and the compositor share these rules, so both paths draw a cover from the same pixels. Small covers up to 25% of the frame are drawn in memory, not on the GPU; a timer repaints only the part that moved (`timerChange`, `updatePicturePatch`), and static covers translated by whole even pixels reuse their converted YCbCr planes (`translatePicturePatch`). A cover that looks the same must stay the same patch object. Sound over two minutes is encoded by two workers. `audioPacketRanges` cuts it only where every clip can start on a whole source sample without earlier state, so the mix stays exact. Black and white preview clips of an assembled edit are copied too: the planner gives them a `tone`, and `ToneTranscoder` recodes the whole picture with the source's motion.
2. Only for 8-bit limited-range BT.709 H.264 in MP4, MOV and MKV (`isSdrBt709Limited` rejects HDR PQ/HLG, BT.2020, BT.601 and full-range sources, and untagged sources below 720p). Sources with reordered frames (B-frames) or CAVLC coding are copied untouched (with smart head on uncovered CABAC B-frame P-anchor cuts), not edited in place, so they render under covers. The "Small file" (`draft`) quality never copies. For `standard` and `high`, `maxSpliceBitrate` scales with the square root of the output pixel rate relative to 1080p30: up to 2.0x the preset bitrate capped at 30 Mbps on `standard` (16 Mbps at 1080p30, 22.6 Mbps at 1080p60, 30 Mbps at 4K30), and up to 2.5x capped at 80 Mbps on `high` (40 Mbps at 1080p30, 80 Mbps at 4K30).
3. A copied piece starts on a key frame or on a **smart head** (`export/avc/smart-head.ts`): when a clip begins mid-GOP within 180 frames of the previous closed IDR and the remaining pictures refer only to pictures at or after the cut, the WASM decoder decodes only the cut frame's I/P ancestor chain, encodes that single picture as an IDR, and copies the rest of the GOP. Pieces under 30 frames are rendered. A rendered piece after a copied one encodes three frames before its first and drops them, because an encoder's very first frame looks worse.
4. The output keeps the project's constant frame rate and exact frame count. Where the source has no new picture the last one is shown again. Where a higher-frame-rate or VFR source (POC type 0) carries disposable non-reference pictures (`nal_ref_idc = 0`), `splice-plan.ts` drops them (`dropTimes`) to match the project rate. Otherwise, when two source pictures fall on one output frame, the second waits for the next frame; at most two may wait, otherwise that group of pictures is rendered.
5. All pieces join into one standard H.264 stream with one SPS (`export/avc/stream-joiner.ts`). The encoder's own settings come from one test frame before the export starts (skipped when 100% of frames are spliced). Rendered pieces are made in memory in limited range BT.709, also with a hardware encoder, so they match the copied ones. If the streams do not fit together, everything is rendered. If that only shows during the export, it starts again without copying. A segment whose pictures cannot be changed, for whatever reason, is rendered instead. A browser that cannot start the H.264 WebAssembly kernel or refuses its shared memory renders everything, so nothing outside `media/splice-segment.ts` may import the splicers directly.
6. Every refusal has a named code and a one-click fix where one exists (`export/splice-reasons.ts`), shown under **Details** in the export dialog (`export-path-banner.svelte`) and returned by `export_preflight` (`kept_pictures_share`, `splice_refusals`, `fixes`). The result keeps `renderPath: 'render'`, and `reencodedSeconds` counts only what went through the encoder.
7. **HEVC sources** (such as iPhone recordings) keep using instant packet copy (`instant-plan.ts`) when cuts are unmodified and clean. Mixed HEVC copy-plus-render is intentionally not built: WebCodecs HEVC encoding is hardware-only (unavailable on Linux software Chrome and Firefox), iPhone CRA/RASL open GOPs require re-encoding leading frames, and an in-place HEVC cover editor would require CTU quadtree, 35 intra modes, AMVP/Merge, DST/DCT up to 32x32 and SAO (~4-5x the size of `avc-kernel`). On devices that do have a hardware HEVC encoder, rendered export already runs at hardware speed.

### Rendered pictures drawn in memory

Where the browser has only a software encoder, `media/video-picture-composer.ts` draws a frame as I420 planes in WebAssembly (`media/planar-compositor.ts`, `media/planar-kernel/`). The decoded planes never go to the GPU and back, which is what took most of the time. With a hardware encoder, `media/hardware-export-probe.ts` probes session capacity, speed, and flush cost off-thread during idle render-ahead or Export dialog warmup (stopping on edits or playback, cached per browser version and settings with bounded expiry; cold exports cap startup probing near 200 ms with one quick session check and refine on the first real segment): untouched full-frame video passes decoded frames straight to `VideoEncoder`, GPU-composited video draws through a rotating `GpuCanvasRing` (`media/gpu-canvas-ring.ts`) with full-resolution decoded frames and persistent pipelined `DirectPacketEncoder` sessions (`media/direct-video-encoder.ts`), while planar color grades, blurs, and spliced exports draw in memory when that beats the GPU round trip. Render-ahead preparation uses at most one hardware session, keeps hardware and software piece keys separate, preserves prepared piece boundaries, and discards hardware-made pieces on a runtime hardware failure. Slow or failing hardware encoders fall back automatically to software.

1. It is one frame at a time, all or nothing. What it cannot draw exactly (clips turned in the editor, blend modes, corner pins, masks, soft crops, most effects, transitions other than the plain ones, unusual colours) returns null and `CanvasStackCompositor` draws the whole frame. Never draw something approximate in memory instead.
2. Both paths must show the same picture. `planar-compositor.svelte.test.ts` compares them with tight limits, so a new case in memory needs one there. The canvas does not smooth edges that fall between pixels; memory does, like the preview.
3. Layers under one that hides them are neither decoded nor drawn. Items that show the same frame of the same source share its decoder.
4. A frame is read only where it shows, and halved while it is read (`planar-frame-reader.ts`). At 4K the workers wait for memory, not for arithmetic, so keep work inside bands that fit the processor's cache.
5. A blur is part of the resampling: more halving, then one filter with the Gaussian's weights. Effects that only change the colour of each pixel are drawn once by the GPU for a grid of colours and then looked up (`planar-look.ts`). `planar-look-limits.ts` says which effects are smooth enough for that.
6. Segments start at cuts and at key frames of the sources (`segment-plan.ts`), so workers do not decode pictures only to reach their first one. On hardware encoders, `media/hardware-segment-plan.ts` merges adjacent plain encoded segments to amortize flush stalls while stopping at splice and damage (`static`/`partial`/`probe`/`repeat`) borders. The number of workers follows the probed hardware session cap or, in software, the processor, memory, and picture size (`segmentWorkerLimits`).

The kernel is AssemblyScript. Edit `planar-kernel/assembly/` and run `bun run generate:planar-kernel` in `apps/web`.

### Rendered exports that skip unchanged frames and macroblocks

Rendered H.264 exports in MP4, MOV and MKV avoid drawing and encoding unchanged frames or unchanged parts of frames (`export/static-plan.ts`, `media/damage-job.ts`, `media/damage-segment.ts`).

1. Before rendering starts, `analyzeTimelineStatics` identifies runs of frames proven identical by the timeline plan (still photos, held title cards, freeze frames, numbers timers between ticks, static covers) and sub-project-rate video (such as 30 fps footage in a 60 fps project). `planDamagePieces` classifies non-spliced pieces as `static`, `partial` (small dynamic layers over a static background), `probe` (large constant-placement video tested at runtime), `repeat` (sub-fps video), or regular full-motion encoding.
2. `static` pieces render only cut frames, encode key frames with `PartialAvcEncoder` (`export/avc/partial-encoder.ts`), and emit non-reference all-`P_SKIP` slices for repeated frames while reusing cached IDR slices at key-frame intervals.
3. `partial` and passing `probe` pieces use incremental planar compositing (`VideoPictureComposer.composeIncremental`, `PlanarCompositor.diffVideoFrame`, `media/damage-rects.ts`) so only changed layers and changed 16x16 video tiles (SIMD `diffPlanes` against the last-drawn reference planes for bounded error without drift) are redrawn, and `PartialAvcEncoder` codes only changed macroblocks and deblocking borders while emitting `P_SKIP` for the rest. `probe` pieces bridge short full-motion transitions (so camera timelines with fades are not shattered), check a 1 KB luma grid fingerprint across the first two rendered frames before allocating diff buffers or loading the partial encoder, and hand already-composed frames directly to WebCodecs without backward decoder seeks when more than 24% of sampled strips (or 30% of macroblocks) change on the probe frame or during sustained motion (>40% for 8 frames).
4. `repeat` pieces compose and WebCodecs-encode only unique frames and splice non-reference all-`P_SKIP` pictures via `StreamJoiner.writeSkipPicture` for repeated frames.
5. Which damage modes run depends on the execution plan's `composition` mode and per-worker settings rather than a second `encodesFromMemory` probe: on GPU hardware composition, `partial` and `probe` are stripped while `static` and `repeat` stay active without CPU readback; on memory hardware composition, `static`, `partial`, and `repeat` stay active when the stream join holds while `probe` is stripped so full-frame hardware segments stay coalesced. Slow or failing hardware retries clear hardware-tagged cached pieces (including `static` and `partial`) and re-plan cleanly in software so encoder streams never mix.
6. `export/avc/frame-hints.ts` defines the shared `FrameHints` contract between the compositor and the encoder. `partial-encoder.test.ts`, `planar-damage.svelte.test.ts`, and `damage-segment.test.ts` guard bit-exact reference reconstruction and incremental compositing.

### Render ahead

While the editor is quiet for 2 seconds (not playing, not scrubbing, no active agent command, export, or heavy media task), OpenPost renders missing pieces of the likely export (last used settings, else default) in browser storage (`export/render-ahead/`) using 1 or 2 background workers. It skips on 4 cores or fewer, on battery below 30% while discharging, with data saver on, or with little free storage, and stops within one frame's work as soon as the person interacts or plays.

1. **Piece store.** Video pieces and encoded audio live in browser OPFS per Workspace and project (never in a local project folder), keyed by an allow-everything SHA-256 fingerprint of all visual/audio inputs, custom definitions, worker font faces (`pageFontFaces()`), media identity, output and encoder settings, colour handling, `RENDER_AHEAD_VERSION`, and SvelteKit's build `version`. App build updates purge older pieces on first open, manifest writes coordinate across tabs with a Web Lock and disk reconciliation, pending RAM writes cap at 64 MiB (deferred into a single post-export flush so cold exports never stall on disk), and one run never evicts its own pieces.
2. **Stable pieces.** Piece borders come from scene cuts, source-time-bucketed key frames, and transitions rather than a timeline-start grid or worker count. Keys normalize time relative to each piece's own start so inserting or deleting clips earlier keeps later pieces valid, while items that depend on absolute sequence time (shader backgrounds, time-based GPU effects, imported sequence-timed captions, running timers, audio mix position) retain their exact timing in the key.
3. **Export dialog and Export.** Opening the Export dialog shares warm workers to render remaining pieces at full worker power, pushes live readiness counts without re-planning, and hands matching in-flight pieces straight to Export so pressing Export never throws running work away. Export streams every valid stored piece (rebasing timestamps and applying `StreamJoiner` slice rewrites when needed), renders missing, damaged, or mismatched-encoder pieces, and persists new pieces. Agents receive the same speed in `export_start` (with `cached_seconds`) and readiness counts in `export_preflight`.
4. **Limits and controls.** Browser storage is capped at the smaller of 4 GiB and 10% of available quota, evicting oldest projects first, and cleared on project deletion, sign-out, Workspace switch, and storage cache clear. One switch in Editor settings ("Prepare exports while I edit", on by default) controls it, with no panel or badge.

## Quick Cut merge

`/quick-cut` redirects to `/video-editor/new?preset=quick-trim`, which imports the chosen files back to back, opens Edit with "Snap cuts to keyframes" on and exports instantly by default. `/video-editor/new` no longer asks "Quick cuts or a full edit?". With one file, the project opens in Quick trim: a Keep ranges / Remove ranges list beside the source monitor alone (In, Out, then Keep range or Remove range, snapped to clean cuts, with the kept ranges drawn on its scrubber), no program monitor, timeline, Clip or Timeline menu, and "Full editor" to leave it. The header Export is the only Export: when the result is a pure packet copy it queues "Same as source" at once with no dialog, and the finished toast reports the path and time; otherwise, and from "Export options", it opens the Export dialog. Kept ranges are ordinary V1 clips, so the full editor shows them on the timeline.

Moves into the editor:

- Multi-stream selection: the media info popover lists tracks; the clip inspector's Audio section gets a "Source track" select (`item.audioStreamIndex`, `videoStreamIndex`) that rendering, waveforms and transcription read.
- Cut lists: timeline menu "Import cut list…" and "Export cut list…" (CSV seconds, CSV timecodes, TSV, chapters, SRT), one module with the existing chapters export.
- "Extract In/Out" command (`'`), the one-key Quick Cut gesture.
- "Snap cuts to keyframes" snapping option, with keyframe ticks on clips when zoomed in.
- Frame capture as PNG, JPEG or clipboard from the preview context menu.
- "Find clips…" on a media item: the repurpose review opens in a side sheet; accepted clips become sequences in the project, or separate projects.
- The lossless engine (above).

Deleted: the route, Quick Cut's waveform, timeline viewport, segment list, transcript cut and cleanup panels, shortcuts and the `QUICK_CUT_*` shortcut ids, `quick_cut_*` strings, the chooser and the broken `smart-cut.ts` (until rewritten). Existing Quick Cut projects, local and cloud, convert once on open into an editor project (sources to media, enabled segments to clips on V1, disabled segments to disabled clips, markers, transcripts and stream choice carried over). The original document is kept hidden for one release.

## Speech

One **Speech** rail panel replaces Captions (Descript's script view and Premiere's Text panel are the references):

- Header: title, scope switch (This clip / Whole timeline), and a menu (transcribe again, model and language, import SRT/VTT, export SRT/VTT, copy text).
- Empty state: "Transcribe" (primary), one line with the real download size the first time only ("Downloads 80 MB once. Media stays on this device."), and "Import SRT/VTT".
- A coverage notice appears only when speech has no text ("18 s of speech has no text"), with a retry on a larger model. Transcription never reports success with missing coverage.
- Cleanup chips under the header: Fillers N, Pauses N, Repeats N. Each chip highlights its candidates inline in the script and has Remove (one undoable edit, toast "Removed 7.4 s · Undo"). Pauses come from audio signal intersected with transcript gaps, never transcript gaps alone. "Shorten pauses to 0.3 s" is the default instead of removing pauses outright. A Review sheet groups suggestions with one sensitivity slider.
- Script body: paragraphs per speaker turn or long pause, timestamps in the gutter, virtualized. Click a word to seek; select to get Delete (shows duration), Correct, Add as text, Copy. Deleted words stay visible struck through and can be restored.
- Captions section at the bottom: On/Off, style preset gallery (default chosen by canvas aspect, with vertical presets clear of TikTok and Reels UI), words per line, karaoke highlight. A safe-area overlay is available in the preview. The caption layer derives from the transcript unless detached; selecting it shows the same style controls in the inspector.

The transcript belongs to source clips (mapped through trims), not to caption items, so deleting captions never loses text editing. The header "Clean up recording" button and the inspector Transcript tab are removed. Agents get the same operations.

**AI placement:** AI is a way of doing a task, not a destination. Speech features live in the Speech panel. Scene detection, scene descriptions and semantic search live in Media > Scenes with one Analyze action. Clip context menu > Enhance holds Clean voice, Remove background noise, Split at scene changes, Upscale and Smooth motion. Music clips get Detect beats, Cut on beats and Sync clips to beats. Voice and music generation live in one Generate entry (Media panel). Editor settings > Models is the only list of downloaded models (one manifest, real sizes, Remove, total). Every AI action uses the same grammar: a one-line size and consent note before the first download, progress in the status chip with Cancel, failures inline with Retry, no engine or quantization jargon. Whisper Tiny is not offered (coverage too poor).

## Agents

- MCP tools are generated from the command registry with the same ids, argument schemas and enablement reasons. Agents can express everything the UI can, including keyframes, easing, motion presets, template fields, color grades and looks, GPU effects, EQ, Enhance voice, ducking, noise reduction, crop, track state, markers, in/out, sequences, project create and canvas.
- Transcript-driven operations: read transcript with word timings, remove words or ranges across linked tracks, remove fillers and pauses with the same review model, generate and style captions including karaoke.
- Batches: up to 50 actions per call with references to items created earlier in the same batch (`$1.id`). One history entry per batch.
- Exports reach Workspace Media and return a media id for publishing.
- Relay latency under 150 ms for a trivial read (long polling or a push channel instead of short polling).
- `editor_reference` becomes paged and searchable. Schema errors name the failing field. Track stacking order is explicit in `timeline_inspect`.

## Performance budgets

Measured on the production build on an M-series Mac with hardware decoding, Chrome stable:

- Editor route: first project interactive under 1.5 s warm cache. Dialogs, the Color page, AI panels, the recorder, the keyframe editor and every gallery load on demand.
- Playback 1080p30: no inspector, transcript or gallery component updates per frame; main-thread scripting under 4 ms per frame.
- Scrub: at least 20 rendered frames per second while dragging over 1080p H.264, and at least 10 over 4K.
- Timeline with 300 clips: select under 16 ms, drag pointermove handler under 4 ms, zoom and scroll without long tasks over 50 ms.
- Inspector slider drag: under 4 ms script per move with 300 clips in the project.

Svelte rules: `$state.raw` for collections replaced wholesale (timeline items, tracks, keyframes, transcript words); `$derived` for derivations, never `$effect` to sync state; keyed `{#each}`; no work in template expressions that scales with item count; a separate fast playhead signal for the playhead line, timecode and preview, and a parked frame (about 4 Hz while playing) for everything else.

## Prune list

Removed: FreeCut project compatibility; stale on-device assistant (Gemma) code; the main-thread histogram scene detector and its menu choice; CSS "Basic" effects (migrated to their GPU equivalents); expressions; property links; live behaviours and Bake; "Retime 0.9x"; the easings.dev catalogue and the second bezier preset list (replaced by the 12 named curves); redundant transitions (9 iris variants collapse into Iris with a shape option; the browser shows about 12 curated transitions with "Show all"); the Motion workspace page (compositions open as nested sequences); voices that imitate real people; the MOSS voice engine (Kokoro and Supertonic remain); Anime4K "Animation" and "3D render" upscale variants; the AI scene captions subtitle layer (scene descriptions stay for search); the duplicate model download, cache and progress implementations (one manifest and one job queue); unused strings; dead symbols.

Kept and improved: motion presets, text motion, template fields, scene search, transcription, captions, cleanup, beat sync, local voice and music generation, upscale and frame interpolation (moved into the media card's "Enhance" menu), stickers, Lottie (fix blank thumbnails), stock, timers.

## Work plan

Each batch is one concern, one or more focused commits, its scoped gate, and a visual check against the real editor at 1280x800, 1440x900 and 1920x1080 in light and dark.

1. Foundations, in parallel: prune; P0 fixes; editor kit, tokens and errors module; playhead decoupling, raw timeline state and scrubber; route split and command registry; instant export engine.
2. Surfaces, in parallel on top of the foundations: shell and header; timeline toolbar, track headers and placement; inspector and rail galleries; keyframe editor and color page; export card and Quick Cut merge; speech workflow; agent operations from the registry; feature prunes.
3. Integration: consistency pass, full browser suite, performance budgets measured, docs and changelog.
