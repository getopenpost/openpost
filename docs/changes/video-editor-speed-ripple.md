### Fixed

- Changing clip speed, speed ramps, reverse, or rate stretch now ripples following clips on the same track and sync-locked tracks by default, moves markers, scales overlays inside the clip, keeps fitting transitions, and rebuilds transcript captions from source time.
- Slowing down a clip followed by another clip now ripples later clips instead of rejecting the edit. Enabling **Keep other clips in place** in the Speed section restores the fixed-position behavior and shows the slowest rate that fits when blocked.

### Added

- `clip.speed` now accepts `itemIds` (for batch speed changes in one call and one undo step) and `ripple` (default `true`), returning each clip's new start and duration.
- `clip.speedRamp` lets assistants create or clear variable-speed curves from `sourceSeconds` or `clipSeconds` points with named easing curves.
