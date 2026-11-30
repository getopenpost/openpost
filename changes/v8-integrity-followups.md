### Fixed

- Deleting a Workspace now removes its designs, design templates and Brand Kit. Before, those rows stayed behind, and a Workspace whose designs had saved revisions could not be deleted. The upgrade keeps existing designs; it clears design and page previews that point at media which no longer exists.

### Changed

- References that stored an empty value for "none" (a Workspace's Organization, a post's Social Set, Workspace-scoped API tokens, prompts, notifications and CLI sign-ins) now store no value and are enforced by the database. The API still returns an empty string for these fields.
- Reordering, adding or removing thread segments saves in fewer database statements.
