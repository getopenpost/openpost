### Added

- Video Editor: Enhance voice on speech clips. One switch plus Strength applies a voice EQ, gentle compression, noise reduction and loudness normalization to -14 LUFS with a -1 dBTP true-peak limiter, the same in preview and export. The detailed EQ, effects and noise reduction sections show what it set.
- Video Editor: the EQ opens in a wide, movable and resizable window with the response curve on top and one card per band; clip, track and master EQ all use it.
- Video Editor: the clip inspector header has the clip's type, an editable name, an enable switch, and Copy attributes, Paste attributes, Reset all, Save as style and Delete.
- Video Editor: with nothing selected, the inspector shows the project's format, frame rate and length, with "Change format…".

### Changed

- Video Editor: the inspector has two tabs, Edit and Animate. Effects is a section of Edit. Sections are grouped by what most people need: essentials open, the rest collapsed with a one-line summary, and an Advanced drawer.
- Video Editor: every inspector value uses the same control row (drag, type, arrows, reset), with units in the field, and a drag records one undo step.
- Video Editor: selecting several clips edits all of them, says "Showing settings shared by N clips", and shows "Mixed" where values differ. Audio effects, ducking and noise reduction no longer change only the first clip.
- Video Editor: the audio mixer shows a channel strip for every track that carries sound, including video tracks with a voice.
- Video Editor: fades from black sit next to opacity, text style chips own stroke and shadow, and each item type has one corner radius. "Create voice from text" moved to the text section's menu.

### Fixed

- Video Editor: the blend mode list no longer reads "Normal: Normal"; modes are grouped under headings and the list keeps the common ones.
- Video Editor: paired X/Y and W/H fields fit five-digit values at narrow inspector widths.
