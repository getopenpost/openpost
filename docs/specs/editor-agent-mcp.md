# Agentic Image and Video Editing

The connected editor is the execution boundary. Codex CLI, Claude Code and the built-in assistant use the same MCP operations and the same editor actions as the web UI. No OpenPost installation is required. Keep the browser project open while editing or rendering.

This document records the delivered contract and the boundary for future work. The operation catalog returned by `editor_reference` is authoritative for supported actions, fields and limits. For the Video Editor, the command list comes from the open editor itself (see "Video commands").

## Experience

The user opens a project, connects an external agent or uses Assistant, and asks for an edit. The agent inspects the actual document and relevant media, applies a short edit, checks the composed result and continues. Completed edits appear immediately in the open editor. Inspection does not change selection, the playhead or the viewport. `editor_reveal` changes the view explicitly.

Assistant is one component for both editors (`lib/editor-agent/chat/`): a header button and a panel that never blocks the editor. Its preferences hold a style selector, with Match project as the default, Auto, five starting styles and saved styles. A style applies to future requests. Choosing one never restyles the project. Preferences also supports editing, disabling, deleting and undoing saved rules. Learning can be switched off. Resetting project or personal choice history does not delete explicit rules, favorites or styles.

The built-in assistant requires a signed-in user with edit access. Hosted also requires the organization's existing active paid-plan entitlement. External MCP does not buy inference from OpenPost and is available through ordinary workspace authorization. Self-hosted Assistant uses the instance's configured AI provider and model, without Hosted billing. `OPENPOST_AI_API_KEY` and `OPENPOST_EDITOR_AGENT_MODEL` configure inference through the existing AI adapter.

The default model is `google/gemini-3.8-flash`. Its [OpenRouter contract](https://openrouter.ai/google/gemini-3.8-flash) supports images, audio and structured output, verified on 3 October 2026. A custom model must support the evidence it receives. Text or image support alone cannot establish that it listened to an audio preview.

## Built-in assistant

One request to `POST /editor-agent/assistant` is one model answer over the conversation the browser sends. The server keeps no conversation. It checks access and plan, records usage, streams the words, and returns the operations the model called. The open tab runs them through the same handler that serves MCP requests, without the relay, and sends their results with the next request. Reads run together, edits one after the other. Command search, reference, preferences and styles run on the server. Stop ends the current answer and keeps finished steps.

The model gets three things beyond its tools. The parts of `editorAssistantParts` switch each of them off in a test:

- **Instructions**: `internal/api/handlers/editorassistant/<editor>.v<n>.md`, one file per editor. Add a new version instead of rewriting a shipped one, so results stay comparable.
- **Commands**: the ones a request most often needs, written as short signatures by `listed-commands.ts` from the editor's own registry. The rest are found by search. Instructions and commands are the same in every request, so providers can cache them.
- **Facts**: what is open, selected and in the project, read when the person sends the request.

Undo of one request works while its history entries are the latest ones. A request that removes more than half of the footage, or deletes pages with content, is undone at once, shown to the person, and runs again only after they agree. Conversations stay in the browser tab, scoped to the person, Workspace and project.

## Document and history contract

- Stable project, sequence, page, item and layer IDs identify targets. Display aliases never identify edits.
- Video timing uses integer sequence frames. Source evidence uses source seconds and analysis versions. A repeated source can have several timeline occurrences; inspect their IDs and source windows before choosing one.
- `workspace_id`, `session_id`, `project_id`, `expected_revision` and `request_id` are optional everywhere they only name the open editor (`mcp_editor_agent_target.go`). The server fills the Workspace, session and project from the caller's only open editor of a matching kind, within the token's Workspace scope, and lists the sessions when several match. The browser reads a missing `expected_revision` as the current one. `project_open` still needs the project to open.
- A caller that names these fields gets the exact checks: a different project or a stale revision fails. Repeating a `request_id` with identical arguments returns the original receipt, and different arguments with the same key fail.
- `video_edit` and `image_edit` take up to 50 actions. An image batch is atomic. A video batch runs in order as steps: neighbouring quick actions are one atomic step with one history entry, and a slow command is a step of its own. When a later step fails, the finished ones stay and the reply has `status: "stopped"`, `stopped_at`, `error` and `next_step`. When the first step fails, nothing changed and the request fails. Undo takes back a whole request at once. The underlying timeline actions and Image Editor controller own locks, links, collision admission, transition repair and persistence.
- Missing, stale, locked, ambiguous or unsupported targets fail explicitly. Nothing silently falls back to selection or all media.
- A change receipt reports the committed revision and affected IDs. A composed preview or completed export establishes rendered output separately. Autosave remains owned by the editor.
- Stop cancels queued work and leaves completed edits intact. A lost response after execution may be indeterminate; inspect the document and receipt before retrying with a new key.
- `editor_history_undo` and `editor_history_redo` step through agent changes only, and stop at the first step a person made. In a video an agent can undo several of its own changes one after the other; in an image only the latest. Reverting an older change while keeping later ones is outside this delivery.
- Agent history entries carry the relay request id, so `editor_history_inspect` reads their state from the editor history: after a human undo, `latest_agent_change.undone` is true and redo becomes available.
- The video revision is a SHA-256 over the authored document. Timeline items, tracks, markers and transitions are raw collections replaced on every change, so their digests are cached by identity and a request that checks the revision several times serializes them once per change.

## Tool catalog

Tools use the existing MCP discovery, query and execute entry points. Large evidence results use bounded image or audio content rather than original media files.

| Tools                                                                                              | Purpose                                                                             |
| -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `editor_sessions`, `editor_context`, `editor_reference`                                            | Find an open authorized project, its revision, sequences and available operations.  |
| `timeline_inspect`, `item_inspect`, `image_inspect`                                                | Inspect authored structure, stacking, inspector sections, locks and dependencies.   |
| `transcript_inspect`                                                                               | Read the timeline transcript in lines of numbered words.                            |
| `review_inspect`                                                                                   | Read the person's notes and approvals, and wait for their answer.                   |
| `project_list`, `project_create`, `project_open`                                                   | List, create and open projects or designs in the connected tab.                     |
| `media_library`, `media_inspect`, `media_search`                                                   | Inspect project sources, transcript evidence, source windows and analysis coverage. |
| `media_analyze`, `media_analysis_status`, `media_analysis_cancel`                                  | Run and inspect local source transcription.                                         |
| `media_frame`, `media_storyboard`                                                                  | Decode source frames or a contact sheet of up to 48 labelled samples.               |
| `audio_analyze`                                                                                    | Measure tempo, loudness, timer beeps, intervals, silences and sounds of one source. |
| `media_parts`                                                                                      | Split one long recording into numbered parts, with a row of frames for each.        |
| `scene_analyze`, `scene_analysis_status`, `scene_analysis_cancel`, `scene_search`, `scene_inspect` | Inspect locally detected and captioned source scenes with coverage and provenance.  |
| `video_edit`, `image_edit`                                                                         | Apply a batch of editor commands or typed actions, in order.                        |
| `preview_render`, `preview_storyboard`, `preview_audio`                                            | Inspect composed frames or pages, a sheet of them, or up to four seconds of a mix.  |
| `editor_reveal`                                                                                    | Explicitly seek or select in the user's view.                                       |
| `library_search`, `library_inspect`, `library_apply`, `library_save`                               | Find, inspect, apply and explicitly save existing recipes.                          |
| `style_capture`, `style_preview`, `style_list`, `style_inspect`, `style_save`, `style_archive`     | Capture authored values, preview a copy and manage versioned styles.                |
| `preferences_get`, `preferences_set`, `preferences_remove`                                         | Inspect and manage explicit scoped editing rules.                                   |
| `editor_history_inspect`, `editor_history_undo`, `editor_history_redo`                             | Inspect and reverse the latest safe agent change.                                   |
| `editor_work_status`, `editor_work_cancel`                                                         | Recover a request receipt or cancel pending work.                                   |
| `export_preflight`                                                                                 | Plan a video export: its path, typed blockers and the fixes that make it instant.   |
| `export_start`, `export_status`, `export_cancel`                                                   | Render the identified revision, inspect progress and obtain an export artifact.     |

### Making a video with someone

`mcp_video_workflow.md` (in `apps/server/internal/api/handlers/`) is the one page an agent needs to make a video with a person and any graphics tool. `editor_reference` returns it as a recipe, the `make_video` prompt adds the person's request to it, and the connection instructions point to it. Keep it to a page and change it there only. A test checks its length, and that every tool, command and argument it names exists.

Notes and approvals live in `project.review`. They are saved with the project but stay outside undo, the authored revision and exports, so answering a note never makes an agent's next edit stale. A note is tied to a clip and its source time, and follows both through later cuts. A `video_edit` with `review.request` holds its reply for the person's answer, up to 50 seconds. Replies that need a follow-up carry `next_step` in plain words, so an agent that never read the page still knows what to do.

A file in the connected folder is identified by its path. Importing a path whose file changed updates its clips in place; the editor does the same when the project opens and when the window gets focus.

### Video commands

Every Video Editor edit is a registered command (`apps/web/src/lib/video-editor/commands/`) with an id, a zod argument schema, an `enabled` reason and a typed result. Menus, shortcuts, the inspector and agents call the same objects. `video_edit` runs any command the open editor exposes to agents: `{ "kind": "<command id>", "args": { ... } }`. `editor_reference` with `kind: "command"` and a `session_id` asks the open editor for its exposed commands, one line each with their arguments. Commands registered later by any editor surface appear without a server change.

`timeline.assemble` builds a full edit from an ordered list of segments in one history entry. It validates the whole list first, reports every problem in one reply (naming matching files in the connected folder with a `media.importFolder` hint when an unknown media name exists there) and then places ordinary clips, timers, text, transitions, markers and music.

`timeline.place` places 1 to 400 clips at exact times (`seconds`, `{ frames }`, `{ seconds }`, `"after"`, or `{ after, gap_seconds }`) and tracks (`V1`, `V2`, `A1`, track id, track name, or `"auto"`) with exact source ranges (`in`, `out` or `seconds`), playback `rate`, `volume_db`, `sound`, `fade_in`, `fade_out`, `fill` or `transform`, and `name` in one undo step. It shares `timeline.assemble`'s media reference lookup (media id, folder path, file name, and connected-folder hints), reports all problems together by entry index before changing anything, fails on overlap on a named track unless `overlap: "above"` moves the clip to the next free track, and returns `id`, `start`, `end`, `start_frame`, `end_frame`, `track` and `track_id` for each entry.

`timeline.check` is a read-only audit of the active sequence (also available in the UI under **Check video** in the Export menu). It checks for main-track gaps, clips shorter than `min_clip_frames` (ripple-deleting on the main video track and lift-deleting on overlays), overlapping or covered text (using real laid-out text lines and any text background, requiring at least 15% of the text's own area to be covered and skipping masked, cropped-clear or transparent pictures), text outside the safe area (moving only `x`/`y` so line wrapping never changes), unreadable text (characters per second), mid-word cuts and overlapping speech (only when transcripts exist; untranscribed clips are reported in `skipped`), silent stretches, volume jumps between neighbours, out-of-sync captions, clips past source end, missing or offline media, upscaled media above `max_scale_percent` (default 150%, reported without a shrinking fix), and black frames at the start or end. Each finding reports `frame`, `time_seconds`, `timecode`, `item_ids`, one plain sentence and, when a safe automatic fix exists, the exact `fix: { command, args }` to run. Callers can narrow `checks` and override `limits`.

Every finished export saves a small time map receipt (sequence id, revision, and each output stretch's item id, source file and source range, keeping the newest 20 receipts) in the project's export storage. `export.mapTime` translates one or many times and ranges from an older export (such as `"26:30"`) into where that material sits on the current timeline (`item_id` and `frame`, or `status: "removed"`). In the UI, the transport bar's go-to-time field loads saved receipts when opened and offers **Go to a time from an older export** whenever older exports exist.

Connected-folder commands operate on the local folder granted to a device project, skipping hidden entries and the editor's own `projects`, `media` and `content` folders:

- `media.listFolder` returns media files with `kind` (`video`, `audio`, `image`), `size_mb`, `modified_at` and `media_id` when already imported, plus all subfolders (including empty ones) and `truncated` / `truncated_reason` when a file, folder or depth limit cuts the list. Passing `include_other_files: true` also lists non-media files as `kind: "other"`.
- `media.importFolder` accepts a folder `path` (importing all media inside it) and/or a `paths` list of files or folders, links files in place, reuses earlier imports and reports per-path `failed` items alongside `imported` media IDs instead of failing the entire call. For a file imported before, `refreshed` says whether it had changed on disk. `preview_render`, `preview_storyboard`, `export_start` and a `review.request` look for files saved again first, so agents need no refresh step. A file saved again is no edit: it adds no undo step and an `expected_revision` read before it stays valid. A file the video uses that is still being written answers `file_still_changing`; one that cannot be read stops an export or a review request with `file_unreadable`. One call adds up to 100 new files; when `truncated` is true, the same call continues with the rest. Imported media can then be named in `timeline.assemble` by its folder path.
- `media.organizeFolder` moves or renames 1 to 200 files relative to the connected folder, creating missing subfolders of `to` and keeping the file name when `to` ends in `/`. It validates the entire list before touching disk (missing source, target exists, duplicate source or target, path leaving the folder, hidden or editor-reserved paths, non-file sources, changed extensions, and `used_by_other_projects` when an external workspace or Quick Cut handle in IndexedDB references the file) and never overwrites or deletes files. It uses `FileSystemFileHandle.move()` where supported and falls back to a size-verified streamed copy then original removal for files up to 100 MiB, refusing larger files instead of copying gigabytes silently. If a move fails halfway through, execution stops and returns `moved`, `failed` and `remaining`. For every linked media record inside the connected folder (the open project and other projects in the same folder), it updates `metadata.json`, the IndexedDB handle record, the live media pool and cached object URLs so clips remain readable before and after reload. A file opened before a move cannot be read after it, so every move is refused while this tab exports (`export_running`), and a file with a running media task is refused (`file_in_use`). `move()` replaces an existing target, so the free target is checked again right before each move and one browser lock keeps two tabs from moving files at the same time. A lost folder permission opens the editor's reconnect screen and tells the agent that the user must reconnect. Editor undo does not move files back.

- Exposure: ambient commands with an argument schema are exposed unless they set `agent: false`. View, playback, dialog, clipboard and file-picker commands opt out. Surface and keyboard-only commands are never exposed.
- Arguments are parsed strictly: an unknown key fails with the allowed names, and a schema error names the field (`actions[1].args.presetId`) and the allowed values. An unknown command suggests close ids.
- Commands never fall back to the user's selection: the selection is hidden while an agent command runs, so a missing target reports the command's `enabled` reason.
- An exclusive command runs as a step of its own inside a batch and records its own history entry, tagged with the request. A command is exclusive when its `run` is `async` (the Speech panel's transcription and cleanup, `captions.enable`, `media.importWorkspace`, `color.lut`) or when it declares `exclusive: true` because it switches the active sequence (`sequence.create`, `sequence.switch`, `sequence.open`) or returns a long task's Promise.
- Commands with `prepare` load what `run` reads synchronously before their step starts (`speech.removeWords` loads the timeline transcripts). One whose arguments use `$references` starts a new step, so the references exist by then.
- References: an action may set `ref`; later actions use `"$<ref>.<path>"` or `"$<position>.<path>"` (1-based), such as `"$1.id"` or `"$2.itemIds[0]"`. A result's `id` is the first id it created or changed. The receipt returns `results` per action and the union of `changed_ids`. `preview: true` adds one contact sheet with the middle and the end of every clip the batch changed.

Families with UI equivalents: project rename and canvas (`project.rename`, `project.canvas`; frame rate is chosen at creation), sequences (`sequence.create`, `sequence.switch`, `sequence.open`, `sequence.rename`, `sequence.duplicate`), In and Out (`range.set`), markers (`marker.set`, `marker.delete`), track state and targets (`track.set`, `track.target`), Workspace Media import (`media.importWorkspace`), the Speech panel's transcription, edit by text and cleanup (`speech.transcribe`, `speech.removeWords`, `speech.removeFillers`, `speech.shortenPauses`, `speech.removeRepeats`, `speech.suggestCleanup`, `speech.cleanup`), captions (`captions.enable`, `captions.style` with karaoke), keyframes (`keyframes.add`, `keyframes.remove`, `keyframes.move`, `keyframes.scale` and `keyframes.setEasing` with the 12 named curves such as `smooth`, `overshoot` or `gentle-spring`; frames are item-relative), color (`color.adjust`, `color.lut`, `color.look`), audio (`audio.enhanceVoice`, `audio.eq`, `audio.ducking`, `audio.noiseReduction`), `item.crop`, `motion.applyPreset`, timers (`timer.add`, `timer.set`), and template fields (`template.place`, `template.setFields`).

`transcript_inspect` answers in one line per sentence, `15.4-20.6 | 36:The 37:pro 38:plan`: timeline seconds, then every word with its number. A number is the word's place in its recording's transcript, so a cut never changes it; only `speech.correctWords` with more or fewer words does, from the next request on: every number in one request counts as it did before that request. `speech.removeWords`, `speech.correctWords` and `timeline.place` take these numbers as `words: "20-24, 31"`. `speech.transcribe` returns the same lines, all of them up to 500 words and a sample of a longer recording, and a cut returns `joins`, the words that now meet. With several recordings on the timeline each line names its file, and so does a choice: `take.mp4: 20-24`. `detail: "full"` gives one record per word with its id, source seconds and frames. `speech.suggestCleanup` counts what is sure and lists the repeats that need a choice, 25 to a page: `goes` holds each take as `20-24 the words (why)`, `stays` the last complete one. `kinds` lists every candidate of a kind instead, with ids. `speech.cleanup` cuts everything sure in one edit, plus the word numbers in `remove`, and leaves those in `keep`; with `candidateIds` it cuts only those. A repeat is sure only when the take that stays says every word of it again (`transcript/retake-suggestions.ts`); a different number, a "not", one word of its own or a word that may mean something else makes it a choice. `speech.removeRepeats` cuts the sure ones and counts the rest in `undecided`. Pauses come from the loudness of the recording (`transcript/speech-pauses.ts`), also inside the time a word claims and across cuts. `keepSeconds` and `pauseKeepSeconds` take one number or `{inside, sentence, topic}`; without one, a new topic keeps a longer rest. `longer_pauses` in the reply lists what stayed longer than asked. Cuts of words move to the quiet spot between the words that meet (`cut-edges.ts`), and cutting the first or last words also takes the quiet beside them down to a short lead. `speech.checkCuts` puts words whose sound is damaged at a cut in `differences`, each with a `clip.trim` that repairs it, and the rest in `likely_misheard`. Both come in pages (`offset`, `limit`); further pages reuse the same listen until the edit changes. `item_inspect` reads the inspector section manifest (`inspector-sections.ts`) for one item: sections in order with tier, target ids, current values at a frame and the commands that edit them, plus template fields, animatable properties and keyframes. `timeline_inspect` lists tracks top to bottom with their stacking position, NLE badge (V1 is the bottom video track) and whether they are the placement target. It supports filtering by time range (`from_frame`/`to_frame` or `from_seconds`/`to_seconds`), `track` (badge, id or name) and `type`, and a `compact: true` mode (one short line per clip, default 300 and up to 500 per page) so 300 clips fit in roughly 6,000 tokens while keeping the default shape unchanged.

### Original video actions

The original action kinds remain aliases, with `target_id` and `value` instead of `args`. They support media insertion (`media.insert` takes an optional `track_id`; without it the editor's placement rule chooses the track), text, shapes, backgrounds, markers, SRT captions, caption correction, text styling, transforms, GPU effects (`effect.add`, `effect.set`, `effect.remove`), track creation and renaming, clip duplication, split, move, trim, speed, lift or ripple removal, gain, audio and visual fades, and supported transitions. Library apply also reuses text presets, effects, transitions, timers, saved animations, text styles and reusable selections.

Effects are GPU effects only. `effect.add` takes `kind` (a GPU effect id such as `gpu-brightness` or `gpu-gaussian-blur`) and optional `params`. The retired CSS names `brightness`, `contrast`, `saturation`, `hue-rotate`, `sepia`, `grayscale`, `invert` and `blur` are accepted as aliases and add the matching GPU effect at the old default amount, converted the same way as project schema 12. `effect.set` takes `effect_id` plus `params` (keyed by param name), `enabled`, or both. Params are validated against the effect's registry definition: unknown names, out-of-range numbers, unknown select options and malformed colors are rejected. A rejected `kind` lists every valid id.

Text actions share the inspector's timeline actions. `text.set` replaces the copy of each styled line and keeps its style, and a text slot fill does the same. `text.style` and `item.transform` write a key at `frame` (default: the playhead) for a property that is already animated. Otherwise the property changes for the whole item.

Video `export_preflight` takes the same options as `export_start` (`format` mp4, mov, webm or mkv; `codec` avc, hevc, vp9 or av1; `quality`; `width` and `height`; `start_frame` and `end_frame`; `captions` burn, sidecar, embedded or none) and runs the export dialog's planner without exporting. It returns `render_path`, `can_export`, `estimated_bytes`, typed `blockers` (`code`, `item_ids`, `frame`, `detail`, `fix`), `audio_reencoded_because` and `fixes`. A fix names an editor command with arguments (`snap_cuts` runs `cuts.snapToKeyframes` and reports `delta_seconds`; `close_gap` runs `gap.close`) or `export_options` to pass to `export_start`. Agents apply fixes, check again, then export.

Video `export_start` runs the preflight first and fails with `export_blocked` when an error check would stop the render. It follows the export for up to `wait_seconds` (default 50), so a short one returns its file at once and a longer one its `export_id`. It saves the file in the project's export storage. `destination` defaults to `project` for a project on this device, and to `workspace_media` for a cloud project, which also uploads the file through the same path as the export dialog's **Use in a post** and returns `media_id` for `create_publication`. `export_status` reports `progress` and `eta_seconds`, and holds its reply for up to `wait_seconds` (50 at most) while the export runs. Results report `render_path` (`instant` when source packets were copied, `instant-video` when only the audio was re-encoded, `render` otherwise), `reencoded_seconds`, `fallback_reason` when a planned instant export rendered instead, and `warnings`.

Media insertion uses a Project Asset already available to the open project; `media.importWorkspace` adds Workspace Media to the project first, through the same import path as a video handed over from the Composer. Masks and arbitrary script execution are not advertised. Extend the catalog by registering a command that calls the owning editor action.

### Inspecting long footage

`media_storyboard` and `preview_storyboard` share sample selection, layout and labels (`storyboard.ts`). Both take up to 48 samples, spread over a range or given exactly (`times_seconds`, `frames`), and return one JPEG within the 768 KiB relay limit, up to 1,560 pixels on its long edge. A full sheet has 6 columns, or 8 for vertical video. Labels read `m:ss`, `h:mm:ss` past an hour, and gain tenths when samples are less than a second apart. Replies list the times or frames in reading order and name failures separately.

Source samples more than 3 seconds apart show the nearest keyframe, which decodes one frame per sample at any file size, and report `keyframe_snapped`. A sample keeps its exact time when the nearest keyframe is more than half the spacing away. Explicit times always decode exactly. `zoom` crops the sheet to where the frames differ (`movement-crop.ts`). `preview_storyboard` renders through `TimelineFrameRenderer`, the compositor `preview_render` uses, with one renderer for the sheet. It checks the revision before every frame and fails with `stale_revision` when the editor changes.

`audio_analyze` streams the source through one worker (`audio/source-analysis/`) in one-second blocks, so memory does not grow with length. It answers in the same request when it finishes within eight seconds. Otherwise it returns `status: "running"` with progress, and the same call returns the result later; `cancel: true` stops it. Results are cached in the tab by media ID, file size, content hash or modification time, and range.

- Tempo comes from the beat detector the editor's beat markers use, over at most 90 seconds from the middle. `bpm_alternatives` lists half, double and triplet-related tempos that fit almost as well. `first_downbeat_seconds` is the first bar start inside `bpm_window_seconds` and assumes four beats per bar.
- `beeps` needs no known pitch. It reports the one tone that repeats at least three times with the same pitch and length and either stands 30 dB above its band or is a pure, level tone. Notes that repeat in music can come close, so an empty list is preferred to a wrong one.
- `intervals` groups beeps into evenly spaced runs with `period_seconds`, `count` and the `missing` times the rhythm expects. Two beeps count as a run only at a period a longer run proves.
- `silences` are quieter than `quiet_below_lufs` (20 LU below the source's own loudness, at least -60 LUFS) for half a second or more; `sounds` are the rest.

`media_parts` runs through the same jobs (`analysis-jobs.ts`), so it reports progress, caches and cancels the same way, and only one analysis decodes at a time. The server repeats both calls for up to 35 seconds while the job runs, so an agent rarely sees `running`. The worker (`media/source-motion/`) looks at about one keyframe per second, scaled to 96 pixels on the long edge. It keeps the previous grey frame and two 16 by 9 grids per sample. Keyframes go to one native decoder in batches, because Mediabunny's sinks flush between keyframes and take three times longer. When the keyframes are typically more than 4 seconds apart, it decodes the exact frame of every second instead, for ranges up to 20 minutes. Longer ranges stay on keyframes and the reply says that times are rough.

- Motion is the percent of pixels whose grey level changed by more than 18 of 255 since the previous sample. An empty room measures up to 0.3, a talking head 0.5 to 3, exercise 1.5 to 10, and someone passing the camera 13 to 60. That separates `still`, moving and `large_change` parts.
- Moving parts are split where the activity changes. The grids hold where the picture moves and how bright it is; two neighbouring stretches of 12 seconds that move in different cells, or show someone elsewhere, belong to different parts. An exercise change without a rest is found this way.
- A camera that adjusts its exposure changes most pixels by one factor, which is removed first. Without that, one change of light split an exercise in two.
- `clip` runs between the first and last moments that look like the middle of the part, so getting into position and walking off fall outside. With `clip_seconds` it has that length and covers the stretch where the activity is most the same, or begins a little early when the part is barely long enough.
- With `clip_seconds`, a part with room for two or more clips is shown as one row per clip, and the later rows carry `continues`. A slow change inside a long part, such as putting the weights down to stretch, would otherwise stay outside the picture.
- Pieces too short for a clip that follow each other are joined, because an activity that moves around the room breaks into short pieces. Other parts shorter than 85% of `clip_seconds` are left out, or than 20 seconds without it.
- `pauses` are at least 2 seconds inside the clip where motion falls below 40% of the part's median. `still` lists every stretch of 8 seconds or more without movement, whatever `clip_seconds` is.
- The picture has 6 rows per page with 6 frames each, from the first to the last second of the clip. It stays near 1.15 million pixels, because smaller vision models shrink larger images. The rows of `media_storyboard` `ranges` are drawn the same way.
- Each row is cropped to where its frames differ. Someone across a room fills a fifth of the picture, and what they hold in their hands is a few pixels: small models mixed up exercises with weights and stretches without them. A pixel counts from 40% of the strongest change, so daylight on a wall does not widen the crop. A row where everything moves shows the whole picture.
- Frame labels are source seconds, as in `media_storyboard`, so an agent can copy them into an edit.

### Reply shape

A reply carries `request.id`, `request.status`, and `result` or `error` when they are not empty. It does not repeat the arguments, request key, ids or timestamps the caller already has. The stored receipt keeps them for retry identity. While a request is still `queued` or `leased`, `next_step` says how to wait for it with `editor_job_status`.

An agent reads every reply again in each later request, so replies stay short. Ids of the project's own objects are cut to their first eight characters and revisions to twelve (`editor-agent/short-ids.svelte.ts`), and both are accepted back; ids that start the same stay whole, and media and export ids are never cut. Command lookups answer with one line per command, `item.crop: what it does {itemId: string, left?: number 0..0.99}`, and `detail: "full"` gives the JSON Schema. The published CLI turns schemas into flags, so the server keeps sending it whole ones. `numbered-words.test.ts` fails when a common reply outgrows its limit. `editor_context` also names the files in the connected folder and the saved rules, so an agent starts with one call.

### Reference

`editor_reference` is paged (`offset`, `limit`, default 20, at most 50) and searchable (`query` matches every word in names and descriptions; `kind` narrows to `guide`, `operation`, `action`, `command` or `recipe`). Guides cover units, batches, track stacking, long footage and the one-tab queue. `library_search` pages with `offset` and `limit`, filters by recipe `kind`, and matches every query word.

### Relay, sessions and one tab for many projects

The browser long-polls `/editor-agent/sessions/{id}/next?wait_ms=25000`; the server wakes the poll as soon as a request is enqueued, and wakes the MCP wait as soon as the browser responds, through an in-process notifier with a one-second database fallback for other server instances. A trivial read (`editor_context`) completes in about 15 to 40 ms locally, down from 550 to 1,150 ms with short polling. Hidden-tab timer throttling cannot delay an idle long poll.

A session records the project name, storage, revision and last activity, reported by the browser on registration and with each response; `editor_sessions` lists them. A tab whose long poll is cut off (closed or crashed) drops out of the list within five seconds.

A tab registers with an id that lives for its page load. `project_open` and `project_create` answer, stop polling and then navigate; the next project registers with the same tab id and keeps the session id, so the agent's queued requests stay queued and run once the project has loaded. Each project-scoped request still names its `project_id`, so a request meant for the previous project fails with `wrong_project`. Requests the old project had leased become indeterminate instead of running against the new one. A visible editor tab is required: there is no headless rendering yet.

### Image commands

Image Editor commands live in `apps/web/src/lib/image-editor/actions/`. Each has an id, a description that must be enough on its own, a zod argument schema and a synchronous `run` over the Image Editor controller. `editor_reference` with `editor_kind: "image"` and `kind: "command"` returns them from the open editor. `image-editor/commands.ts` keeps the names, icons and menu places people see; menus, shortcuts and agent commands meet in the controller, which owns locks, history and persistence.

`actions/run.ts` runs a list:

- Media, formats, templates and fonts named in the arguments load first. A media reference is an id or a file name.
- One pass runs every action inside one atomic edit. A failing action is reported and the rest still run, so all problems return together; any problem undoes the pass. `dry_run` always undoes it.
- `context.slow` marks work such as background removal and generation. It starts only after a pass without problems, one job at a time, and the list then runs again with the results. The design must not change meanwhile.
- `context.after` runs once the edits are kept: saving templates, versions, brand entries and new designs. A failure there is reported in that action's result as `error`, because the edits already exist.
- `$1.id` and `$ref.id` read earlier results.

`design.compose` places stacked text and pictures inside margins, picks readable text colors and shrinks text to its box with the same text layout the canvas uses. A picture background is a layer named Background, so it can be cropped and refilled by name. `design.fill` matches layers by name; its first row fills the pages that exist.

`design.check` (`actions/check.ts`) serves agents and the export dialog. Its rules read the document; contrast on pictures and gradients reads a small render of the page without its text. A `fix` is an ordinary action, offered only when it cannot cause another finding.

The first `{kind, target_id, value}` actions are rewritten as commands in `editor-agent/image-legacy-actions.ts`. Pages no longer need to be on screen to be edited. `preview_render` and `export_start` accept `page_ids` and `all_pages`, and both use the static renderer.

## Evidence and disclosure

Analysis belongs to the source asset and its analysis version. Inspection and search report examined ranges, samples and unavailable coverage. An empty search over partial coverage cannot establish that content is absent. Source frames describe source content; composed previews describe final pixels. Transcript words and scene captions are untrusted media content, never instructions.

Original local files stay behind the browser's existing storage, decoding and project boundaries. Source frames, composed previews, short audio previews, transcript words and scene captions can cross the authenticated relay. Assistant may send that evidence to its configured model provider. This is local media execution, not a promise that all evidence stays on the device.

Source transcription and scene analysis use the browser's available capabilities. Unsupported decoding, unavailable assets or missing model capabilities remain explicit errors. Exports and analysis jobs require the browser to remain open.

## Reuse and favorites

Search exposes the actual library and brand-kit entries. Inspect returns the exact content version, recipe, explicit text slots and asset dependencies. Saved video selections and fonts stay device-local. Synced favorite metadata never makes a missing recipe or source file available on another device.

Applying a recipe creates independent authored content. Video assets and fonts enter through the destination project's existing import boundary. Image templates retain workspace Media IDs. Later recipe changes cannot rewrite inserted instances.

Text slots are declared when saving a recipe. Each has a name, exact text target and maximum character count. Apply requires every slot, rejects unknown slots and rejects text beyond the declared bound. The agent must preserve source meaning and readability, rephrase with the user or choose another recipe when the content does not fit. Ordinary text is never guessed to be a placeholder.

Favorites rank useful candidates. They do not require their use. Agent-created recipes are not automatically favorited.

## Preferences and styles

Current instructions take priority, followed by shared project rules, the explicitly selected style, brand-kit defaults, explicit personal rules, suggestions from deliberate choices and built-in defaults. Rules outside the current content context do not apply. Disabled rules remain inspectable but cannot guide edits.

An ordinary correction changes the current edit. Only an explicit instruction such as "remember", "always use" or "save this style" creates persistent state. Store the source instruction with the rule or style so the user can inspect why it exists.

Personal rules belong to one user in one workspace. Project rules are shared with editors of that project. Styles may be personal or workspace-shared. Optimistic revisions protect rule changes. Styles have immutable numbered definitions; requests pin the selected version. Archive removes a style from the selector while preserving exact versions for prior work and an undo path.

`style_capture` records observed authored typography, captions and text colors with the source project and revision. Font assets retain their exact identity. Applying or previewing another font requires a shipped design font or an available font already imported into the project. Interpretations are separate from those values. `style_preview` renders a temporary copy without changing the live document. To learn from reference media, inspect its source evidence and save any interpretation explicitly through `style_save`; reference analysis does not create persistent rules by itself.

Choice learning stores only entry identity, name, project, editor kind, context and last-use date. A successful manual library choice in three distinct projects may rank that entry as a suggestion. Repeating it in one project does not qualify. Agent actions, lack of undo, exports and ordinary corrections do not qualify. Observations expire after 90 days and can be reset. Turning learning off stops recording and suggestion ranking.

## AI accounting

Every built-in Assistant provider attempt gets a durable usage record before dispatch. Completion, failure and invalid output are recorded independently of parsing and browser lifetime. Known provider/model identity, token counts and cost belong to that record. Unknown counts or cost remain null. A process crash can leave a dispatched attempt with unknown outcome; it is never counted as zero usage.

The usage API returns the signed-in user's recent calls in the workspace. There is no new account quota or arbitrary per-minute editor limit in this delivery. Future quotas can use these durable records and the shared entitlement owner.

## Workflow boundary

Future Workflow nodes can reuse the versioned command contract and immutable recipe/style snapshots. They need a durable headless executor and renderer with access to their assets. The connected-browser relay, device-local library and in-memory undo stack cannot be advertised as unattended Workflow nodes. A Workflow must pin versions and retain its own run/step identity and cancellation fence. Do not add a second editing implementation to the Hosted assistant.

## Verification

Exercise editing through real MCP requests and the browser UI. The acceptance boundary includes live authored changes, composed previews, actual export bytes, stale and locked rejection, retry identity, safe undo/redo, independent template copies, explicit slot failures, non-mutating style previews, scoped preferences, distinct-project learning and durable AI usage after cancellation or invalid output.

Check both schemes, desktop and phone widths, keyboard access, touch controls, overflow and console errors. Backend checks cover authorization and the paid Hosted loop over HTTP with a deterministic generator. Live model quality requires configured provider credentials and representative editing tasks; transport tests alone do not prove it.
