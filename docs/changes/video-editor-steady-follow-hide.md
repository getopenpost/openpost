### Added

- **Steady (video stabilization):** Stabilize shaky clips in the Video Editor with per-source camera motion measurement (translation, rotation, and scale), a live Strength slider, a Keep still tripod mode, automatic minimum crop display, shot-cut splitting, pan preservation, and the `clip.stabilize` agent command.
- **Follow object:** Draw a box on a video clip to track a moving object and generate position keyframes on titles, stickers, shapes, or zoom via the inspector or `motion.follow`, with jump-and-fix markers wherever tracking lost the subject.
- **Hide an area:** Blur, pixelate, or cover sensitive regions (plates, screens, faces) in the Video Editor (`clip.hide`) and in finished Recorder captures over a time range, still or following, with fail-safe box holding and widening when tracking is lost.
