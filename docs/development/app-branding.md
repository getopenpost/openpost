# App branding

App branding lets an organization show its own name and logo instead of OpenPost inside the authenticated app. It is independent of themes, workspace names and avatars, and the content-creation Brand kit.

## Configure branding

Organization owners and admins use **Settings → Organization → Name, logo and themes**. There is one profile per organization: a name (it starts as the organization name) and an optional square logo. A checkbox switches it on or off for every workspace in the organization, client workspaces included. Switching it off keeps the name and logo for later. Workspace admins, members and clients do not see or change it; each workspace still has its own avatar.

Names contain 1 to 60 characters without control characters. Logos are square PNG, JPEG or WebP up to 1 MiB and 2048 pixels per side. The server decodes and normalizes them to PNG, strips embedded metadata, and rejects output larger than 1 MiB.

## Runtime boundary

The web app applies branding to navigation, contextual logos and loading screens, document titles and the browser favicon. The native app shows the same name and logo while it opens a workspace; its tab headers name the workspace only. A logo that fails to load falls back to the OpenPost mark with the brand name.

Sign-in and other public entry screens, public profiles, emails, installed PWA and native icons, store listings, documentation, provider authorization, billing and operator identity, and technical identifiers keep OpenPost. Branding is not a global string replacement. Custom domains and public entry branding need a separate product boundary.

Web runtime identity is memory-only and bound to the current user and workspace. Workspace changes, sign-out and public routes never keep another workspace's identity. Theme selection and scheme changes do not change branding.

## Persistence and authorization

`apps/server/internal/services/appbranding` owns validation, writes, image access and storage cleanup. `app_branding_profiles` holds one row per organization with the profile, an `enabled` flag and a revision. Writes take the shared organization fence, recheck that the caller is an organization owner or admin, and compare the expected revision.

Logos are saved through `BlobStorage`. A save can keep the current logo by id or upload a new one. Anyone who can review in a workspace can read the logo while branding is on; while it is off, only organization owners and admins can. Responses are private and non-cacheable. Failed writes clean uncommitted objects; replacing or removing a logo and deleting the organization enqueue durable storage cleanup.

Huma owns `GET` and `PUT /app-branding/{workspace_id}` and the logo read. Generated OpenAPI and `@openpost/api-contract` own the transport schema. `@openpost/query-catalog` owns the shared read key and policy. A save invalidates the branding reads of every loaded workspace in the organization.

## Verify changes

HTTP tests in `apps/server/internal/api/handlers/app_branding_test.go` cover the default, permissions, switching on and off, revision conflicts, logo validation, privacy while off, and cleanup. `apps/server/internal/database/app_branding_migration_test.go` covers the move from the earlier organization and workspace profiles. `tests/app/settings.spec.ts` covers saving, the sidebar, document title, reload, switching off, and public entry pages.
