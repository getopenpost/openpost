### Added

- **⌘K** or **Ctrl+K** now finds everything in your workspace: posts and each network's version, replies and messages, notes, links, media and accounts. Half a word is enough, and accents do not matter. A result opens where the words are.
- A search page with filters by kind, network and period. Published posts show their best number, with **Write a follow-up** and **Post again** in their menu.
- Phones have the search beside the bell.
- `openpost search` in the CLI, `search_workspace` for agents and `GET /api/v1/search` find the same things.

### Changed

- Search in Posts, Inbox, Create and Media ignores accents and matches the start of words, in every language. Media also still finds letters inside a file name.
- Self-hosted: this version builds search indexes on posts, comments, messages, notes, links and media when it starts. On a large database the first start takes longer.
