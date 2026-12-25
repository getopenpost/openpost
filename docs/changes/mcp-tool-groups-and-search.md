### Changed

- Reduced the default `/mcp` tool listing to 18 everyday core tools plus `search_operations`, `query_operation`, and `execute_operation`, cutting initial MCP context from ~72k tokens to under 10k tokens while keeping every operation and legacy tool alias callable.
- Added `?tools=all` and `?tools=<groups>` filtering on `/mcp` (with OAuth resource normalization), `--tools` on `openpost-mcp`, and a "What can this AI see?" chooser under **Settings > You > Developer access** that updates the copied MCP address and bridge command.
- Upgraded `search_operations` with tool groups, group listing (`what groups are there`), synonym and rare-word partial-match ranking, Video Editor command discovery (including live open-editor commands), and bounded search responses under ~2,500 tokens.
- Consolidated closely related editor operations of the same safety level (`media_analysis`, `scene_analysis`, `editor_history`, `editor_job_status`, `editor_job_cancel`, `library_read`, `library_manage`, `style_read`, `style_manage`, `preferences_manage`) while keeping all previous tool names as unlisted aliases.
