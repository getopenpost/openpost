### Fixed

- ChatGPT, Claude, and other MCP clients that register themselves can now connect end to end. Registration accepts the standard `grant_types` and `response_types` fields, ignores metadata OpenPost does not use, and names the value it rejects.
- The `mcp:read` and `mcp:full` scopes that OAuth discovery advertises can now be registered. A client that registers with them, or with no scope, gets an MCP token that works at `/mcp`, stays read-only for `mcp:read`, follows the workspaces and accounts you approve, and stops working when you disconnect the application.
