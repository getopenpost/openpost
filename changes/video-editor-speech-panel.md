### Added

- The Video Editor's **Speech** panel replaces Captions: transcribe one clip or the whole timeline, edit by text, clean up and caption in one place. Click a word to seek, select words to delete (with the cut's length), correct, add as text or copy, and type over a selection to correct it. Deleted words stay in the script struck through and put the cut back when clicked.
- Cleanup chips count fillers, pauses and repeated takes and highlight them in the script. Each removes in one undoable step with "Removed 7.4 s · Undo"; pauses shorten to 0.3 s. **Review** groups every suggestion with one sensitivity slider and a preview per row.
- A **Captions** switch builds caption layers from the transcript, with style presets, words per line, lines and karaoke. Vertical videos start with a style clear of the TikTok, Reels and Shorts buttons, and a **Safe area** overlay shows those zones in the preview.
- Agents can run `speech.transcribe`, `speech.removeWords`, `speech.correctWords`, `speech.removeFillers`, `speech.shortenPauses`, `speech.removeRepeats`, `speech.suggestCleanup`, `speech.cleanup`, `captions.enable`, `captions.style` and `captions.export`, the same commands the panel uses.

### Changed

- The "Clean up recording" dialog and the inspector's Transcript tab are gone; their work happens in the Speech panel. Caption style in the inspector uses the editor's standard rows and no longer scrolls sideways.
- Repeated takes are found when a sentence is said again after a short aside, such as "let me say that again".

### Removed

- The CLAP filler-confidence model (164 MB) is no longer downloaded; fillers come from the transcript. Its cached files are removed when you open **Models**.
