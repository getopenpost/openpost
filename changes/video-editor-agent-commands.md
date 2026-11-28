### Added

- Video Editor commands for agents and menus: project canvas and rename, sequence creation and duplication, In and Out, markers, Workspace Media import, color, looks and LUTs, EQ presets, ducking, noise reduction, crop, motion presets and template fields.
- AI agents can run every Video Editor command through MCP `video_edit`, including the Speech panel's transcript cleanup and captions, up to 50 per batch with references to earlier results.
- Agents can create and open video projects in the connected tab, so one browser tab processes many videos one after another.
- New `item_inspect` and `transcript_inspect` tools read an item's inspector sections and the timeline transcript with word timings. `editor_reference` is searchable and paged, and lists the editor's commands with their argument schemas.

### Changed

- Agent requests reach the open editor through long polling, so a simple read takes tens of milliseconds instead of about half a second.
- `editor_sessions` names each project, its storage and revision, and drops closed tabs within seconds. Agent history shows when a person undid the agent's change.
- `timeline_inspect` lists tracks from top to bottom with V1 and A1 labels and track targets, and `library_search` pages beyond 30 results.

### Fixed

- Agent transcript reads and transcription status work in cloud projects.
