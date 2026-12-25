### Fixed

- Changing the speed of a video clip now moves the clips after it, so no black gap appears, and captions, titles, markers and transitions stay with the picture. Background music plays on without a cut.
- You can slow down a clip that has another clip after it. Turn on **Keep other clips in place** in the Speed section to leave the rest where it is.

### Added

- `clip.speed` changes many clips in one call and one undo step, and returns where each clip now starts.
- `clip.speedRamp` lets connected AI apps set or clear a speed curve on one or many clips.
