### Fixed

- The media picker now keeps loading older files as you scroll past the first 100 items.

### Changed

- Uploading several files to the Media Library now refreshes the library once per batch instead of once per file.
- Moving a post in the Calendar now updates that post in place without refetching the full calendar or accounts.
- Media tiles and compact post rows now load right-sized thumbnails lazily instead of oversized previews or originals.
- Opening Posts now loads the list and all status tab counts in one request instead of five.
