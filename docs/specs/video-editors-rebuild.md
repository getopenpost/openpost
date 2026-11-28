# Video editors rebuild: Cloud Video Projects + local-first editing

Status: approved by owner in session (all open questions answered). This spec is the source of truth for the rebuild; tickets reference it.

## Goal

Replace the retired Video Editor with one local-first editor and a rebuilt recorder, while keeping signed-in authored projects portable through Cloud Video Projects:

1. **Video Editor** (`/video-editor`) — multi-track timeline editor ported from FreeCut (MIT). Signed-in projects belong to the current OpenPost Workspace by default. Users can still create Local-only projects in a chosen folder. Transcription, transcript/text-based cutting, subtitles, silence removal, export.
2. **Quick trim** — a preset of the Video Editor (`/video-editor/new?preset=quick-trim`) that places chosen recordings back to back with Snap cuts to keyframes on, so trims export instantly by packet copy. It replaced the separate Quick Cut editor (LosslessCut, GPL-2.0, was a behavioral reference only; no code ported). See `docs/specs/video-editor-overhaul.md`, "Quick Cut merge" and "Instant export".
3. **Recorder** — screen / webcam / combined / audio capture, one shared module, entry points both standalone (`/record`) and inside the Video Editor. Signed-in recordings become required Project Assets in a Cloud Video Project by default. Local-only capture still downloads ordinary files.

Cloud projects synchronize portable authored state, required original Project Assets, revision history, named checkpoints, and conflicts. Device view state, filesystem handles, derived caches, downloaded models, and unsaved exports remain local. History inspection compares immutable revisions with the latest saved version, never the unsaved open timeline. It shows authored names and semantic changes without restoring or loading media. Local-only projects never sync unless the user starts an explicit import. Final exports cross into Workspace Media only through an explicit save or composer handoff.

## Naming and domain terms

- Full editor product name: **OpenPost Video Editor**, route `/video-editor`.
- Lossless trimming: **Quick trim**, a Video Editor preset. `/quick-cut` remains only as a redirect to the preset and as the one-time converter for saved Quick Cut projects.
- Durable domain terms to retain in Hindsight: **Cloud Video Project** (Workspace-owned portable authored state and required Project Assets), **Project Asset** (source material required to reproduce a project), **Local-only project** (user-chosen disk folder holding project data), and **Recording** (capture produced by the recorder).
- `/video-editor` and `/record` are the editor routes; `/quick-cut` redirects. The old `/video-studio` and `/studio` aliases do not exist.

## Architecture

`apps/server/internal/services/videoprojects/` owns authorization, immutable revisions, mutation application, conflict branches, checkpoints, Project Asset references, Trash retention, and completeness. Web and mobile consume the portable contract in `packages/video-project/`. The editor keeps storage mechanics behind its repository boundary, so timeline and route components work with project concepts rather than choosing cloud or filesystem persistence directly.

Cloud saves use versioned, idempotent mutation batches with stable targets. A stale batch rebases when its targets are disjoint from newer work. An overlapping change creates an explicit conflict branch instead of silently replacing another device's edit. Saving a conflict as a copy creates independent Project Asset references with the same stable media IDs and shared originals. Media completion and storage failures update every reference in the Workspace. Unlinked uploads must finish before a copy is created; failure keeps the local conflict edit. Originals use the configured `BlobStorage`; lightweight project state loads before optional originals, and `Keep available offline` pins the required originals on that device.

Ported from FreeCut (adapt React→Svelte 5 runes, Tailwind 4 + bits-ui `ui/` primitives, and paraglide i18n). Product chrome inherits the resolved organization theme. Preview, timeline, image pasteboard, guides, handles, scopes, and signal meters use explicit protected editor roles so authored media and editing geometry remain stable across every theme:

Protected roles resolve with the active light or dark scheme. They preserve contrast and signal meaning without imposing a dark editor surface inside a light theme. Authored pixels, scopes, meters, and other literal output may remain fixed.

| Layer                                                                                                                                                                                        | Source                                                    | Port strategy                                                                                                   |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Workspace storage (`workspace-fs`: root handle, handles-db, bootstrap, paths, fs-primitives, atomic writes, index, media, project-media, trash, transcripts, thumbnails, waveforms, exports) | FreeCut `infrastructure/storage/workspace-fs/`            | Near-verbatim (framework-free)                                                                                  |
| Project document + migrations                                                                                                                                                                | FreeCut `types/project.ts`, `shared/projects/migrations/` | Verbatim types, trimmed item-type surface                                                                       |
| Timeline stores + command/undo system + edit actions (split, ripple, slip/slide, range removal incl. silence/filler/transcript)                                                              | FreeCut `features/timeline/stores/`                       | Logic verbatim; Zustand→Svelte runes classes (getState/setState/subscribe maps cleanly)                         |
| Clock, video-sync-plan, video-timing, audio-scene, preview audio graph                                                                                                                       | FreeCut `runtime/player`, preview utils                   | Verbatim (framework-free)                                                                                       |
| Workers: filmstrip, waveform, silence-detection, media-processor, whisper (+decoder/chunker/resampler/word-timings)                                                                          | FreeCut workers                                           | Verbatim; transformers.js via existing npm dep (3.8.1), not CDN                                                 |
| Media library/import/dedup/thumbnails/waveforms/proxies                                                                                                                                      | FreeCut `features/media-library` services                 | Services verbatim; store/UI Svelte                                                                              |
| Transcription engine + transcript editing model + silence removal + captions cue builder                                                                                                     | FreeCut transcription + timeline utils                    | Verbatim logic; dialogs/panels Svelte                                                                           |
| Export pipeline (settings resolution, packet-remux fast path, canvas render orchestrator/engine, render queue)                                                                               | FreeCut `features/export`                                 | Verbatim engine core; reduced item-type renderer surface                                                        |
| Preview composition rendering                                                                                                                                                                | FreeCut `runtime/composition-runtime`                     | Rewrite in Svelte (largest rewrite surface): `<video>` pool + transform wrappers + text/subtitle canvas overlay |

Dependencies in `apps/web/package.json`: `mediabunny@^1.51.0`, `@mediabunny/prores@1.51.0`, `@huggingface/transformers@4.1.0`, `onnxruntime-web@1.26.0-dev.20260410-5e55544225`, and `fflate`.

### Current parity scope

- The project model includes all ten FreeCut timeline item kinds: video, audio, image, Lottie, text, subtitle, shape, adjustment, controller, and composition. Reusable compositions support nested timelines and controller-based Motion parenting.
- Local music generation, upscale, and frame interpolation are implemented. The packaged ACE-Step path passed a fixed-seed real-model WebGPU run with a valid, non-silent 10-second stereo WAV. Local scene captions, semantic and visual search, embeddings, and three-engine local voice generation are present.
- Keyframes include the value graph, dope sheet, spatial curves, transition guards, and shared multi-key editing.
- Projects support reusable top-level sequences and nested compound clips. Composition FPS edits preserve authored frame counts, so their duration in seconds changes. Existing instances retain the `sourceFps` captured at insertion; new instances use the current source FPS. Preview and export resolve nested frames through that instance rate.
- Local transcription uses Parakeet by default and offers Whisper Tiny, Base, Small, and Large v3 Turbo, with language and WebGPU fallback.
- No bundled models/audio: transcription downloads on first use (HF CDN) and caches in-browser; self-hosted offline installs get everything except transcription. Supersedes nothing in ADR 0006 (that ADR concerns distribution of assets we no longer bundle). Editor interaction sounds use `cuelume`, not bundled clips.

## Lossless trimming (Quick trim)

The editor's instant export (`lib/video-editor/export/instant-plan.ts`, `packet-copy.ts`) copies packets when the timeline is a run of unmodified cuts from compatible sources, and the export dialog names the path and the fixes that make it instant. Quick Cut's capabilities live in the editor as commands: Extract In/Out (`'`), disabled clips (Shift+E), Snap cuts to keyframes, cut-list import and export, frame capture, per-clip audio and video stream choice, and Find clips. Saved Quick Cut projects, local and Cloud (`schemaFamily: 'quick-cut'`), convert once on open into an editor project with a stable id derived from the Quick Cut id (`project/quick-cut-conversion.ts`); the original document stays where it was, hidden from project lists.

## Recorder

The recorder uses `getDisplayMedia` for screen capture and `getUserMedia` for webcam and microphone capture. Screen and camera share a monotonic timebase and write WebM or MP4 chunks through a crash-safe worker. Microphone audio stays in the camera file, or the screen file when no camera is selected; screen and microphone audio are mixed when both belong to the screen. Microphone-only capture remains an audio file. The standalone `/record` page turns a signed-in capture into one Cloud Video Project with aligned clips, while Local-only mode downloads ordinary files. Video clips expose Detach audio for separate linked editing, with link and unlink independent of audio playback ownership. The Video Editor Record action uploads each capture as a Project Asset before inserting its linked timeline item. Recoverable scratch artifacts remain on the device until the cloud save or local download succeeds.

## Send to OpenPost

After any export completes (Video Editor exports folder, finished recording): "Use in a post" uploads the file via the existing media upload endpoints into the workspace Media library, with success state + "Compose" deep link reusing the existing composer attach flow. No return-token round trip; the old `/video-editor/return-tokens` contract dies with the backend deletion. Composer keeps its outbound "Edit video" handoff: `/video-editor/new?source=media:<id>` creates a project and imports the workspace media; with `preset=quick-trim` the project starts with Snap cuts to keyframes on. The user sends results back manually. Composer-side error keys for return tokens are removed.

## Deletions (Phase 0)

Frontend: `apps/web/src/lib/video-editor/`, `apps/web/src/routes/video-editor/`, old i18n `video_editor_*` keys except stock-media + composer/media keys re-homed (stock API fns move to new `$lib/stock-media.ts`), `packages/video-project/` trimmed to extract `StockMediaProvenance` (then package deleted; consumers repointed), old e2e specs (`tests/app/video-editor*.spec.ts`), scripts (`fetch-video-editor-models.mjs`, `generate-video-editor-audio.mjs`, benchmark scripts), static dirs (`apps/web/static/video-editor-audio/`, `video-editor-models/`), CI excludes, knip/build-graph/asset-surface manifest entries, `@openpost/video-project` wiring.

Backend: `handlers/video_editor.go`(+test), `internal/videoproject/`, routes registration, `tagVideoEditor` retag for stock_media, models (`VideoProject*`, `VideoReturnToken`, `MediaAttachment.VideoProjectID`), `handlers/media.go` video_project plumbing, `services/medialifecycle` revision joins, revision-backfill helpers, config `OPENPOST_VIDEO_MODEL_BASE_URL`. New migration drops `video_projects`, `video_project_assets`, `video_project_revisions`, `video_return_tokens` (+ indexes, backfill columns). Migrations 053/054/068 remain immutable history.

Contracts: regenerate `apps/web/openapi.json`, `packages/api-contract/src/schema.d.ts`, docs-site copy after route removal.

Docs/marketing/legal: docs-site `usage/video-editor.md` rewritten for the new model; marketing launcher/tools pages retargeted; third-party notices add FreeCut (MIT) + mediabunny (MPL-2.0) attributions; privacy inventory entries updated; repository-map row updated; durable domain terms retained in Hindsight.

## Acceptance criteria

1. Old editor fully gone; `bun run check -- backend`, `-- frontend`, `-- contracts` pass; app boots with no dangling references.
2. Video Editor: pick workspace folder → create project → import media (copy/link) → multi-track timeline edit (split/trim/move/delete/undo-redo) → frame-accurate preview with audio → transcribe → edit by text (delete words applies ripple cut) → remove silence (signal + speech modes) → add transcript captions (burn-in + .srt sidecar) → export mp4/webm → exports listed → Send to OpenPost works.
3. Quick trim: choose files → cut on keyframes → instant export verified stream-copied (no re-encode when eligible) → use in a post.
4. Recorder: screen, webcam, audio, combined recordings land in workspace and import into the editor.
5. Chromium-only gate shows the existing unsupported page elsewhere.
6. i18n complete in en, es, fr, de, pt, pt-BR, tr, ja, ko, and zh; ux-consistency bar passes; cuelume sounds on key interactions.
7. Changelog entries under `changes/`.

## Out of scope (v1)

Android wrapper optimization for the full editor, real-time collaborative editing, presence, and shared cursors remain outside the initial v1 build. Mobile capture and non-destructive clip preparation feed Cloud Video Projects without claiming full timeline or export parity. Post-v1 parity work now includes three-engine local voice generation, durable editor-generated images, upscaling, frame interpolation, and a commercial-safe local ACE-Step music generator. The other applicable items stay in the active FreeCut parity backlog.

## Speech and signal analysis

There is one editor. `/video-editor/new` creates a project directly (no chooser) and preserves the composer source and publication return context.

The editor uses `lib/video-editor/audio/analysis-client.ts`. Signal detection applies the existing RMS detector to compact per-window levels. Speech detection runs Silero v5 through the maintained `@ricky0123/vad-web` adapter and shared ONNX runtime. Workers decode 16-second PCM chunks and retain only compact levels or voice probabilities. Cancel terminates the worker. The shared client snapshots reactive stream selections into plain worker messages without changing the selected indices, and releases the worker if dispatch fails. Removable ranges intersect across every retained audio stream and channel, keeping speech present in any of them. Analysis only proposes ranges; users review and apply through the editor's existing mutation and export boundaries.

References audited: LosslessCut (GPL-2.0, behavior only, no code copied), auto-editor (Unlicense, audio-level behavior only), ricky0123/vad (ISC adapter), and Silero VAD (MIT model). The shipped speech-model notices live in `apps/web/static/licenses/silero-vad/LICENSE`. Cuts off a keyframe render unless they snap to one; eligible keyframe cuts use stream copy.
