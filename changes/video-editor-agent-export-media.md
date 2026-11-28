### Fixed

- Video exports started by an MCP assistant or the built-in Assistant now reach Workspace Media, and the assistant receives the media ID to attach the video to a Post. Pass `destination: "project"` to `export_start` to keep an export in the project only. Results also report whether the export copied the source without re-encoding (`render_path`) and any warnings.
