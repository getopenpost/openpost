### Changed

- App branding is now organization branding: one name and square logo that organization owners and admins can show instead of OpenPost in every workspace, client workspaces included. Turning it off keeps the name and logo for later. Workspace overrides, dark logos and wordmarks are removed; each workspace keeps its own avatar.
- `PUT /api/v1/app-branding/{workspace_id}` replaces the separate organization and workspace branding writes and takes `enabled` with a `profile` of `display_name` and an optional `logo`.
