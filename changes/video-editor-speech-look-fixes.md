### Fixed

- Video Editor: Repeats still finds a repeated start after filler or pause cuts split the take.
- Video Editor: a word deleted in the Speech script always stays visible struck through, with Restore, even when the cut clipped its edge.
- Video Editor: caption and title previews load their font before drawing, so a reopened project shows the same captions as the export.
- Video Editor: "Lines: 2" captions break lines to fit the caption box, so the export never shows a third line.
- Video Editor: Generate (AI voice and music) moved to its own tab under Media, and Editor settings has a Models page listing downloaded models, linked from every model picker.
- Video Editor: when the Assistant is unavailable it says why, offers the next step (plans, configuration or retry) and hides the prompt box.
- Video Editor: lazily loaded panels show a skeleton while loading and a retry when loading fails; transcription shows "Finishing the transcript" instead of sitting at 100%.
- Video Editor: each line of a two-line text template (Lower Third, Speaker) can be a template field, from a Template field switch in the Text section or the layer menu, which now says why a layer has no fields. Agents get `template.addField` and `template.removeField`.
- Video Editor: each applied motion preset has Easing and Length controls in the Animate tab, so an Overshoot slide-in takes two clicks. Agents get `motion.retimePreset`.
- Video Editor: the motion presets panel uses the editor type scale, shows each preset as a glyph that plays on hover or focus, and adds a preset as a separate layer with Alt-click instead of a second button per tile.
- Video Editor: Fit in the keyframe sheet frames the keys, short animations open framed, and the sheet shows only animated properties when the clip has keys.
- Video Editor: the Color page clip row shows one graded thumbnail per clip with its number and start time, and Shift or Cmd-click selects several clips so a look or pasted grade reaches all of them.
- Video Editor: Looks preview the frame under the playhead, a look sets Primaries Temperature and Tint instead of adding a second hidden Temperature control, empty scopes say why, and color controls keep a readable width with sentence-case labels.
- Video Editor: the timeline ruler shows frames when zoomed in past one label per second, text clips keep Frame among the visible sections, Appearance summarises the clip opacity instead of the animated value, caption files are named after the project, the cleanup button names what it removes, and Safe area sits above the caption styles.
- Video Editor: Repeats finds a repeated sentence even when transcribed word timings overlap by a few hundredths of a second.
