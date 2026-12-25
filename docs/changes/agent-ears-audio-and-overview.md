### Added

- Extended `preview_audio` to stream up to 60 seconds per call (timeline mix or raw source) as compact mono audio with automatic paging and non-hearing facts (transcript words, loudness per second, silences, and cached music, applause and laughter).
- Added `audio.checkMix` (with `audio.masterVolume` and `audio.trackVolume`) and a one-line mix check bar in the Audio mixer to measure integrated loudness, true peak, speech against music, clipping, sudden jumps and silent channels for social (-14 LUFS) or broadcast (-23 LUFS) targets with one-click fix commands.
- Added tempo-change tracking, quiet/build/loud energy sections and full structured output to `music.detectBeats` (for clips or sources), plus `cuts.toBeats` to snap existing cuts to beats or plan cut times for N clips.
- Added `media_overview` to summarize up to 200 files in one call with cached per-file metrics and an optional paged contact sheet, and `media.goodMoments` to rank usable ranges from local signals with plain-word reasons.
- Fed cached silences, loudness and cheap black start/end frame checks into `timeline.check` with explicit `skipped` reporting for unmeasured files.
