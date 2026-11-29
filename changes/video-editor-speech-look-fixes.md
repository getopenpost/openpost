### Fixed

- Video Editor: Repeats still finds a repeated start after filler or pause cuts split the take.
- Video Editor: a word deleted in the Speech script always stays visible struck through, with Restore, even when the cut clipped its edge.
- Video Editor: caption and title previews load their font before drawing, so a reopened project shows the same captions as the export.
- Video Editor: "Lines: 2" captions break lines to fit the caption box, so the export never shows a third line.
- Video Editor: Generate (AI voice and music) moved to its own tab under Media, and Editor settings has a Models page listing downloaded models, linked from every model picker.
- Video Editor: when the Assistant is unavailable it says why, offers the next step (plans, configuration or retry) and hides the prompt box.
- Video Editor: lazily loaded panels show a skeleton while loading and a retry when loading fails; transcription shows "Finishing the transcript" instead of sitting at 100%.
- Video Editor: each line of a two-line text template (Lower Third, Speaker) can be a template field, from a Template field switch in the Text section or the layer menu, which now says why a layer has no fields. Agents get `template.addField` and `template.removeField`.
