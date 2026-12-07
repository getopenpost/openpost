### Added

- Mention Discord roles, people, `@everyone` and `@here` by typing `@` in a post's Discord tab. OpenPost publishes the real mention tags and pings exactly the mentions you pick.

### Changed

- The Discord Mentions settings now appear only on posts that already use them. The `mention_policy` API setting keeps working.
- Discord permission changes reach OpenPost within a minute instead of 15 minutes.

### Fixed

- A Discord picker selection now pings only the selected text, even when the same message contains a typed mention of the same role or another broadcast. New broadcast selections stay bound to the Discord server where you chose them.

- Explain what a Discord bot needs when a mention option is unavailable, and document enabling Server Members Intent and the @everyone permission.
