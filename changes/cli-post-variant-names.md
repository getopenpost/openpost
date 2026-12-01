### Changed

- **Breaking:** the `openpost publication` command group and the rendition names are removed. Use `openpost post` for everything:
  - `openpost publication create|list|view|update|delete` is now `openpost post create|list|view|update|delete`
  - `openpost publication validate|schedule|cancel|publish-now|retry|events|comments|reply` is now `openpost post validate|schedule|cancel|publish-now|retry|events|comments|reply`
  - `renditions <publication-id>` is now `post variants <post-id>`
  - `delete-rendition` is now `post delete-variant`
  - `reply <rendition-id>` is now `post reply <variant-id>`
  - `inbox --publication-id` is now `inbox --post-id`
- `openpost post update --content` now always derives the title from the new content unless you pass `--title`.
- JSON output keys still mirror the API, including `publication_id` and `renditions`.
