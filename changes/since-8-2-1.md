### Added

- The sidebar Inbox item shows your unread count, with a dot when the sidebar is collapsed, and the Inbox tabs show unread comments and messages.
- Public profiles draw posting activity as a dithered heatmap with month and weekday labels, a hover and keyboard readout, and a legend, in your theme's primary color.

### Changed

- The composer fits images that are over a destination's limits, such as Bluesky's 2 MB per image, on its own instead of showing a Fit button. The original stays in your library.
- Analytics compares networks in a compact table, one row per measure and one column per network, with the leader in each row emphasized.
- The web app and marketing site run on SvelteKit 3, which closes open security advisories in SvelteKit 2.

### Fixed

- Threads and LinkedIn comments show the commenter's name and picture.
- Portrait camera photos keep their orientation, so Bluesky no longer crops them into a landscape frame and thumbnails are no longer sideways.
- Image uploads refuse TIFF files, which no destination accepts, closing a crash on crafted files.
- When the app cannot load its startup files, it shows "OpenPost could not show this page" with Try again instead of a blank page.
