### Added

- `gradient.style` edits an existing gradient layer's colours, angle and opacity in place, and a font list command lets agents discover bundled and workspace fonts.

### Changed

- `design.copies` and `page.duplicate` return each new page id with a compact map of layer names to new layer ids.
- `editor_reference` detects the open editor kind when `editor_kind` is omitted, and deduplicates shared command schemas with `$defs`.

### Fixed

- Smart resize keeps touching, overlapping and nearby layers grouped together instead of pulling pieces apart across aspect ratios.
- Thumbnail `small_headline` checks no longer flag headlines already readable at 168 pixels wide or return fixes that overflow the text box.
- Image editor MCP docs, recipes and tool metadata now name `library_read` and note that `export_start` and `preview_render` work for both editors.
