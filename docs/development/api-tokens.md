# API Tokens

OpenPost API tokens are account credentials for the REST API, MCP clients, the CLI, and automation. Create one token per client in **Settings → Personal → Developer access**, give it the narrowest scope and workspace boundary that works, and revoke it when that client no longer needs access.

## Create and store a token

1. Enter a name that identifies the client or job.
2. Choose a scope and, when possible, one workspace.
3. Choose 30 days, 90 days, one year, a custom expiration date, or **Never**. The server rejects dates in the past or more than one year away.
4. Confirm that it is you with your password, a passkey or a linked sign-in service.
5. Create the token and copy the full secret from the one-time result.

The full secret is never stored in plaintext and cannot be shown again. OpenPost lists only a short prefix, scope, workspace boundary, creation time, last use, expiration, and active, expired, or revoked status. If the secret is lost, revoke it and create a replacement.

An omitted or JSON `null` `expires_at` uses the finite 90-day default. A token never expires only when it is created with **Never**, which sends `never_expires: true`; a request that also sets `expires_at` is rejected. Such tokens, like tokens from older versions that have no expiration, work until they are revoked. The settings list shows them as never expiring. An organization SSO policy with a maximum token lifetime still applies and gives the token that policy's expiry instead. Prefer a dated token for automation you can rotate.

## REST scopes

Use an `Authorization: Bearer <token>` header. REST scopes are operation allowlists, not route-prefix guesses. Unknown operations and legacy Echo routes fail closed, except for the named instance-hosted upload-session content step returned by the documented create-session operation.

`api:read` permits the documented read operations for workspaces, workspace settings, publishing accounts, provider readiness and capabilities, social sets, media metadata and usage, publications and events, validation, and posting schedules.

`api:write` includes `api:read` and permits the publication create, edit, rendition, schedule, publish-now, and retry operations; the complete media upload-session flow (create, a returned instance-hosted content URL when applicable, and complete), metadata update, favorite, trash, restore, batch delete, and analysis-retry operations; social-set changes; and posting-schedule changes. It does not grant the older direct or batch upload routes, account administration, billing, identity, token-management, or arbitrary MCP access.

The generated [API Reference](api-reference.md) is the source for paths and request bodies. A `403` from a valid token means its scope or workspace boundary does not permit that operation.

## MCP and CLI scopes

- `mcp:read` exposes only query operations through MCP.
- `mcp:full` adds MCP operations that change OpenPost or call a social provider. The MCP client still controls its approval prompt.
- `cli:full` is what the CLI and a phone paired with a code hold. It reaches every workspace operation and, when it is not bound to a workspace, organization operations. An unbound token owned by an instance administrator may set `intent=certification_test` when starting provider authorization and `execution_intent=certification_test` when queuing publication work. These test intents are separate from the provider-readiness ledger routes under `/api/v1/admin/provider-readiness`, which require a signed-in browser session, as does the rest of the instance control plane.

No token reaches the person's own account settings, their other tokens, their connected apps or instance administration. Those need a signed-in session, and `internal/api/config.go` classifies every operation. A `cli:full` token can also read the app's start state, because a paired phone opens with it.

REST scopes cannot call MCP, and MCP scopes cannot be used as generic REST credentials. This separation keeps each credential tied to its real client contract.

## Workspace boundaries

A workspace-bound token can use workspace-owned resources only in that exact workspace, subject to the user's current role there. Losing workspace membership also removes that workspace access. Organization-level resources are unavailable to workspace-bound tokens. An all-workspace token follows the account into workspaces joined later and keeps the organization-level commands its scope allows, so reserve it for deliberate account-wide automation.

If an organization requires SSO, its token policy can deny app tokens or require a one-workspace boundary. Creating a token for that workspace requires a current browser-session assurance from one of the organization's approved identity providers. The token inherits that provider and assurance time, cannot use organization-level resources, and is rejected after the configured assurance age.

The `scoped` token policy does not bind existing credentials to a workspace. Unbound tokens cannot access resources that require SSO. Revoke them and issue one assured token per required workspace, or choose `deny`.

The browser CLI approval page lets the user choose a workspace or all workspaces. The backend checks workspace access when you approve the connection and when the CLI or MCP client collects the token. If the organization requires SSO, exchange also checks that the original sign-in provider, assurance age and token lifetime still meet policy. CLI and MCP approval endpoints require a signed-in browser session, so an existing bearer token cannot authorize a new credential. See the [CLI guide](https://openpo.st/docs/automate/cli) for the CLI device flow.

For installed apps, token validation checks that the app and installation remain active and that both still allow the granted scopes. Removing a scope also stops accepted work that depended on it.

## Rotation and revocation

Create the replacement first, update the client, confirm it works, and then revoke the old token. Revocation is immediate and irreversible. `POST /auth/logout` ends whichever session or token made the request and names it in `ended`, which is how a paired phone and `openpost auth logout --revoke` end their own access. Expired and revoked tokens are rejected before the requested operation runs, and their full secrets never appear in lists, logs, or activity views.

A password reset ends every API token, CLI and MCP credential and app installation of the person. A password change keeps those already in use unless the request sets `end_apps`, and a changed sign-in email keeps them too. Approvals that no client has collected always end.

`services/accountaccess` owns all of this and is the only writer of a stored password. It locks the person's row before anything else. Code that stores new access must hold that row with `services/credentialguard` and check the login it rests on in the same transaction, so a recovery and a new credential can never miss each other. Every table in `services/secretlifecycle/register.go` states what a recovery does to its rows.
