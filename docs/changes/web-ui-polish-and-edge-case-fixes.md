### Changed

- Older account, approval, review, onboarding, search, profile, and settings screens now match the rest of the web app with hairline sections, shared dialogs and sheets, keyboard focus states, and reduced-motion support.
- Menus, selects, and popovers open from their trigger control, and phone-width dialogs adapt cleanly into sheets.
- Startup loads only the default theme fonts, defers occasional dialogs and editors until opened, and cuts idle work across themes, icons, and dithered surfaces.

### Fixed

- Leaving Notification preferences or Queue reminders within 400ms of changing a setting now flushes the save instead of silently dropping it, and switching workspaces no longer writes edits to the wrong workspace.
- Switching workspaces from the command palette now waits for the unsaved-changes confirmation before navigating away.
- Cancelling or losing focus during a Recorder hide-box draw, Video Editor timeline drag, or Image Editor panel resize no longer leaves the interaction stuck; Remove Background ignores stale results and keeps edits made while it ran; dragging opacity commits one undo step instead of two.
- Blocked browser storage no longer crashes workspace loading, inbox sends, or workflow views, and avatars with emoji or non-Latin names no longer split characters.
