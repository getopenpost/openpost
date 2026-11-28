### Removed

- The Video Editor no longer offers the MOSS Nano voice engine. Kokoro and Supertonic remain, and a saved MOSS choice falls back to Kokoro.
- Upscale no longer asks for a footage type. The Animation and 3D render variants are gone; every upscale uses the general model.
- AI scene captions no longer add a subtitle layer of scene descriptions. Scene descriptions stay available for scene search, and existing scene-caption layers become plain subtitles that keep their text and timing.

### Changed

- Transcripts now belong to the source media. Transcribing a clip adds to that file's transcript, the transcript panel reads from it, and deleting the caption layer no longer removes the text. Correcting words updates the transcript and the caption layers made from it, keeping their bold, italic and alignment. Older projects keep working from their caption layers.
- Editor settings > Models is the one list of downloaded models. It shows what each model is for, its real size or the size of its first download, total storage, and Remove all. Feature panels no longer embed their own model lists; transcription shows a one-line size note before the first download.
- Transcription defaults to Whisper Base and no longer offers Whisper Tiny.
- Clip context menu > Enhance holds Clean voice, Remove background noise, Split at scene changes, Upscale and Smooth motion. Upscale and Smooth motion render an enhanced copy into Media and move the clip onto it, keeping its trim and crop. They are no longer in the media library's tile menus.
- Music clips have a Beats submenu with Detect beats, Cut on beats and Sync clips to beats. The timeline toolbar's Beat markers panel is gone; beat detection reports in the task list.

### Fixed

- Pause cleanup only proposes stretches where the audio is quiet. A gap in the transcript that contains speech is no longer offered as a silent section, and the "Transcript gaps" mode is gone. The transcript view marks such gaps as untranscribed speech.
- Transcription reports when detected speech has no text ("18 s of speech has no text") instead of showing success.
- Transcript words and captions no longer carry Whisper's leading spaces, so corrections and exported captions have single spaces.
- SRT and WebVTT files can be imported from Import media or the transcript panel. They line up with the selected clip, or start at the beginning of the sequence.
- Embedded subtitles from a file that is not on the timeline are added at the playhead instead of failing.
