### Changed

- AI assistants connected through MCP now start with a short list of everyday tools instead of all 116, about 10,000 tokens instead of 72,000. They find every other tool, and every Video Editor command, with a search.
- Pick what an assistant sees under **Settings > You > Developer access**: everyday tools, some groups such as Video or Inbox, or everything. The address and the bridge command update as you choose. The same choice works with `?tools=video,publishing` or `?tools=all` on the address and `--tools` on `openpost-mcp`.
- Tool search understands everyday words, can list the tool groups, and keeps its answers short.
- Some editor tools that belong together are now one tool, such as undo and redo. The old names keep working.
