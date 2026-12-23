### Added

- Agents connected to the Video Editor can check a whole edit in one image. `preview_storyboard` renders up to 48 frames of the finished sequence, with effects, text and transitions, and labels each with its time.
- `audio_analyze` lets agents measure a recording's tempo, loudness, silences and interval timer beeps. It groups evenly spaced beeps into intervals and names the ones that were not heard, so a workout can be cut by its timer.
- `editor_reference` has a guide for inspecting long footage.

### Changed

- `media_storyboard` shows up to 48 readable frames, or the exact moments in `times_seconds`, and stays quick on hour-long files. `zoom` crops them to where things move, so hands and small objects are readable in a wide shot. It now returns `times_seconds` instead of one object per frame.
- Editor tools reply with the request's id, status, and result or error only. They no longer repeat the arguments.
- Beat detection finds the song's tempo more reliably instead of half or two-thirds of it.
