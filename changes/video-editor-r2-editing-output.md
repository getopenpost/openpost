### Fixed

- Video Editor: after marking In, clicks on the source scrubber seek again. The marked range moves from a thin bar below the scrubber.
- Video Editor: editing a multi-line title on the canvas keeps its layout. Each line edits on its own, select-all stays in one line, and the edit is one undo step.
- Video Editor: Export offers "Make it instant", "Move cuts" and other fixes only when applying them really makes the export instant. Moving cuts never brings back source that a transcript edit or a ripple delete removed.
- Video Editor: the keyboard placement status no longer stays over the Export dialog or other dialogs. It names the track and time as you move, and the arrow keys stop at the outermost track.
- Video Editor: music generation asks before a large model download and names its size. Downloads, transcription and voice show plain progress with bytes or elapsed time instead of sitting at 0%, with no engine names.
- Video Editor: toasts sit in the timeline's lower corner, one at a time, so they no longer cover the playback controls.
- Video Editor: click the transport timecode to type a time such as `45`, `1:30`, `00:01:02:15` or `+2s` and jump there.
- Video Editor: in the transcript, a clicked word is removed with Backspace or Delete, and the script is one tab stop that arrow keys move through.
- Video Editor: an export for a post keeps "Open composer" on screen until you use or dismiss it. Export presets explain themselves in tooltips, and the sequence size option no longer truncates.
