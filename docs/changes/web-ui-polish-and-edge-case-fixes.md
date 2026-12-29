### Changed

- Older account, approval, review, onboarding, search, profile, and settings screens now match the rest of the web app with hairline sections, shared dialogs and sheets, keyboard focus states, and reduced-motion support.
- Menus, selects, and popovers open from their trigger control, and phone-width dialogs adapt cleanly into sheets.
- Startup loads only the default theme fonts, defers occasional dialogs and editors until opened, and cuts idle work across themes, icons, and dithered surfaces.
- Settings search now indexes App name, App logo, AI spend, and Hosted provider health.

### Fixed

- Leaving Notification preferences, Queue reminders, Schedule settings, or owner reply/email forms with pending edits now saves or prompts instead of silently dropping changes, and concurrent workspace or branding saves no longer overwrite newer edits or write to the wrong workspace.
- Switching workspaces from the command palette now waits for the unsaved-changes confirmation and rechecks access before navigating away.
- Rapidly switching threads, filters, dates, accounts, or plans across Inbox, Analytics, Publications, Media, Today, Calendar, Composer, and Checkout no longer flashes stale responses, triggers duplicate submissions, or uncovers an outdated Paddle price event; large Analytics datasets no longer overflow the call stack.
- Cancelling or losing focus during Recorder hide-box/stream actions, Video Editor timeline drags, Image Editor strokes/pinch/panel resizes, Workflow canvas drags, or Media reorders no longer leaves interactions stuck or leaks camera/screen/microphone streams; Image Editor and Screenshot Templates flush pending autosaves when hidden.
- Blocked browser storage no longer crashes workspace loading, inbox sends, workflow views, or editor recovery; avatars with emoji or non-Latin names no longer split characters; narrow 320px RTL and 200% enlarged-text layouts no longer overflow or clip primary actions.
