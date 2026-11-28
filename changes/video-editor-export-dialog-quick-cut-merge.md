### Added

- The Video Editor export dialog leads with the export path: Instant export, Instant video or Full render, with up to three reasons and a one-click fix for each (snap cuts to keyframes, close a gap, use the source size or codec, use an SRT file, or show the item on the timeline).
- Export presets name the outcome (Same as source, Best quality, Recommended, Small file, Vertical), with a range card, a file name and a checklist of what is ready.
- Exports queue and close the dialog. A pill in the header shows progress, and one popover holds the queue and previous exports with Download, Open, Use in a post, Retry and Cancel.
- Quick trim: choose one or more recordings and they open back to back in the Video Editor with Snap cuts to keyframes on, ready to export without re-encoding.
- Extract In/Out (`'`), disabled clips (Shift+E), cut-list import and export (CSV, TSV, chapters, SRT), frame capture as PNG, JPEG or clipboard from the preview, and Find clips… on media items.
- Files with several audio tracks list them in the media info, and the clip inspector's Source track chooses which one a clip plays in exports, waveforms and transcripts.
- Agents can plan a video export with `export_preflight`, which returns the export path, typed blockers and fixes, and pass format, codec, quality, size, range and caption options to `export_start`.

### Changed

- Quick Cut is now part of the Video Editor. Quick Cut links open Quick trim, and saved Quick Cut projects open as editor projects with their cuts, disabled segments, markers, transcripts and track choices.
- Send to OpenPost uses the export dialog's settings and shows its upload progress in the header.

### Fixed

- The exports panel no longer shows unreadable dark-theme text in the light theme, and finished exports no longer show raw storage paths.
- Clearing the export queue no longer cancels the render in progress.
