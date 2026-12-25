### Added

- Added `timeline.place` for placing 1 to 400 clips at exact timeline times, tracks and source ranges in one undo step with batch validation and optional `overlap: "above"` track stacking.
- Added `timeline.check` and a **Check video** panel in the Video Editor's Export menu to find timeline, text, audio, caption and media issues, jump to each finding and apply safe fixes in one click.
- Added export receipt time maps, the `export.mapTime` command and **Go to a time from an older export** in the transport timecode field to map review timestamps from earlier exports onto the current timeline.
- Added time-range, track and type filters plus a compact one-line-per-clip mode to `timeline_inspect` for large timelines.
