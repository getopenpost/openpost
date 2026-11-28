### Changed

- Video Editor: new projects and sequences start with one visual track (V1) and one audio track (A1). Placing, dragging, pasting, source monitor edits and agent inserts share one placement rule: the targeted track first, then V1 for video and A1 for audio, stacking b-roll above the talking head instead of hiding it underneath.
- Video Editor: source monitor edits create the same clip as Place, a video clip that carries its own sound, instead of separate linked video and audio clips.
- Video Editor: agents can omit `track_id` on `media.insert` to use the placement rule.
- Video Editor: the timeline toolbar is one row with the sequence switcher, visible Select, Blade and Trim tools with a hint chip, split, ripple delete, snapping, linked selection, audio skimming, markers, mixer, keyframes and zoom with a one-click Fit.
- Video Editor: track headers show V1/A1 badges that set the target track, always-visible state icons, and dim hidden or muted tracks with a dither pattern. The track menu sets the height and adds tracks above or below.
- Video Editor: the pointer position on a clip edge chooses trim, ripple or roll without switching tools, with matching cursors and a hint.
- Video Editor: the first clip on an empty sequence zooms the timeline to fit.
- Video Editor: the clip menu is grouped as Edit, Clip, Audio, Enhance and Arrange, adds Paste and Duplicate, and Arrange > Repeat… places 1 to 100 copies of the selection with a gap and an optional end boundary.

### Fixed

- Video Editor: Left and Right step the playhead one frame (Shift: ten) after selecting a clip instead of moving the clip. Press Enter on a focused clip to move it with the arrow keys.
- Video Editor: combined clips draw the waveform in a band below the filmstrip instead of over it.
