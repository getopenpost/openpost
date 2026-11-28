### Changed

- Every Video Editor browser (effects, transitions, text, elements and scenes) is now the same gallery: one search, section chips, a favorites chip, poster thumbnails with one live preview on hover, a star, arrow-key navigation and a tooltip that says what a click does ("Apply to talk.mp4" or "Add at 0:12").
- Elements is one scrolling gallery with Shapes, Backgrounds, Stickers, Animations and Timers. Text is grouped into Titles, Lower thirds and Callouts with "Add text" first. Effects and Transitions are two tabs, and Transitions shows twelve common transitions first with "Show all".
- Library is no longer a separate panel: favorites are a filter in every gallery and saved items appear at the top of the gallery they belong to.
- The nine Iris transitions are now one Iris with a Shape option, and the five shape reveals are one Shape reveal. Existing projects convert on open.
- The CSS "Basic" effects are now their GPU equivalents everywhere, including existing projects, the inspector and the editor agent.
- Media cards show the duration on the thumbnail, a waveform for audio, and one "..." menu (also on right-click) with Info, Rename, Relink, Enhance and Delete. Stock appears only when a stock provider is configured.
- The video editor start page shows a poster frame for each project.

### Fixed

- LottieFiles animations without a GIF preview no longer show blank tiles.
- Effect and transition thumbnails in the rail now load.
- Scene search keeps its toolbar on one row and says "1 scene" instead of "1 scene(s)".
- Files that cannot be imported say so on their card instead of showing an empty info table.
