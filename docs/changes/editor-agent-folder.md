### Added

- Connected agents can organise files in the folder of a device Video Editor project with `media.organizeFolder`, creating subfolders, moving and renaming files without overwriting or deleting anything, and keeping linked project clips working across reloads.

### Changed

- `media.listFolder` now includes subfolders (including empty ones), file kinds, last modified dates, optional non-media files (`include_other_files`), and a truncation notice when a limit cuts the list.
- `media.importFolder` now accepts folder paths and reports broken or missing paths individually while still importing the rest.
- `timeline.assemble` now hints to call `media.importFolder` when an unknown media name exists in the connected folder.
