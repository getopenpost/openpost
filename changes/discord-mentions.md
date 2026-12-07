### Added

- Support `mention_policy: "everyone"` for Discord bots when the bot has Discord's Mention Everyone permission in the target channel, along with quick-insert controls for `@everyone`, `@here`, and selected role or member mention tags in the composer.

### Fixed

- Removed the duplicate "None" choice on Discord Mentions and other select settings that already define a default option, and preserved unavailable saved select values as disabled choices with a clear reason.
