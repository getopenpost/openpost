### Changed

- The mobile app uses shared grouped rows, animated segmented controls, haptic press feedback, and confirmation drawers instead of system alerts across Posts, Inbox, Media, Analytics, Scratchpad, More, shared content, and onboarding.
- Release Android APKs enable R8 shrinking, resource shrinking, English resource filtering, and mobile ARM ABIs, while deferring non-critical startup work for faster launch and smaller downloads.

### Fixed

- Mobile avatars with emoji or non-Latin names show the full first character instead of a broken glyph.
- Mobile inbox badge polling pauses while the app is in the background instead of running on an active timer.
- Mobile forms keep inputs visible above the keyboard, prevent duplicate submissions and concurrent offline video upload races, respect reduced-motion changes during celebrations, and fit narrow RTL screens cleanly.
