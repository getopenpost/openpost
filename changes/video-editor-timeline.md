### Changed

- Video Editor: new projects and sequences start with one visual track (V1) and one audio track (A1). Placing, dragging, pasting, source monitor edits and agent inserts share one placement rule: the targeted track first, then V1 for video and A1 for audio, stacking b-roll above the talking head instead of hiding it underneath.
- Video Editor: source monitor edits create the same clip as Place, a video clip that carries its own sound, instead of separate linked video and audio clips.
- Video Editor: agents can omit `track_id` on `media.insert` to use the placement rule.
