### Changed

- Writing in the composer stays responsive with fewer background checks and lighter previews.
- Autosaving a draft updates the sidebar in place instead of reloading every draft page.
- Publishing and scheduling ask each network about a post once instead of up to three times, all accounts at the same time.
- API: a refused publish or schedule request now lists what stops the post for each account in `issues`.
- Opening the composer downloads less JavaScript up front by deferring preview cards until needed.

### Fixed

- Hiding the tab while publishing a post no longer triggers a competing draft autosave.
