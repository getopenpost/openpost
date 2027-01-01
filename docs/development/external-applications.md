---
description: Register external applications, request delegated OpenPost access, exchange OAuth credentials, and receive signed publication events.
---

# External applications

OpenPost can authorize third-party applications without sharing a user's password, social-provider tokens, or broad API token. External applications use OAuth authorization code with PKCE, receive short-lived REST access tokens and rotating refresh tokens, and can call only the operations mapped to their approved scopes.

This authorization is separate from provider OAuth. An external application can inspect approved social accounts and publish through them. It cannot connect, reconnect, or remove a social account.

## Register an application

An instance administrator opens **Settings → Instance → External applications** and registers:

- a display name;
- a public or confidential client type;
- one or more exact HTTPS redirect URLs;
- the largest set of scopes the application may request.

OpenPost returns the client ID and, for a confidential client, its secret. The secret is shown once. Rotating it invalidates the previous client secret. Revoking the application revokes every installation and access credential issued to it.

Registration is operator-controlled by default. An operator can enable RFC 7591-style dynamic registration with `OPENPOST_OAUTH_DYNAMIC_REGISTRATION_ENABLED=true`. When enabled, the authorization-server metadata advertises `/oauth/register`. The endpoint accepts at most 10 registrations per client IP each hour (the address the trusted-proxy policy resolves, or the peer address without one), 10 redirect URLs per client, 120 characters in a client name, and 2,048 characters in each redirect URL. The endpoint validates `grant_types` (must include `authorization_code`; the response always lists `authorization_code` and `refresh_token`, the grants every client can use), `response_types` (`code`), `token_endpoint_auth_method`, and `scope` against the same list the authorization-server metadata advertises, ignores other RFC 7591 metadata, and answers unsupported values with `invalid_client_metadata` and a description naming the value. The scopes are the granular scopes plus `mcp:read` and `mcp:full`; a registration cannot mix the two kinds. A client that omits `scope` registers with `mcp:read mcp:full` as its ceiling, so MCP clients that ask for scope at authorization can connect. The ceiling is not a grant: the user approves the scopes, workspaces, and accounts on the consent screen. Do not enable it unless the instance is intended to accept unreviewed clients.

## OAuth flow

Discover the server at `/.well-known/oauth-authorization-server`. The authorization endpoint is `/oauth/authorize`, the token endpoint is `/oauth/token`, and the RFC 7009 revocation endpoint is `/oauth/revoke`. Each of the two accepts 600 requests in 10 minutes from one client IP, then answers `429` with `temporarily_unavailable`.

Use authorization code with an S256 PKCE challenge. Public clients use `token_endpoint_auth_method=none`. Confidential clients can use `client_secret_post` or `client_secret_basic`.

The consent screen lets a workspace administrator select one, several, or all currently eligible workspaces. "All" is a shortcut that records each current workspace as its own grant. It does not include workspaces joined later. Each selected workspace also records selected social accounts or all social accounts that exist at approval time. Accounts connected later are not added automatically.

One installation owns one refresh-token family and separate workspace grants. Access tokens last one hour. Refresh tokens last up to 90 days and rotate on every use. Reusing a rotated refresh token revokes the whole family. Losing administrator access suspends the affected workspace grant immediately. Organization SSO and token policy are checked when consent is granted and whenever the credential is used.

## Scopes

| Scope                   | Access                                                                 |
| ----------------------- | ---------------------------------------------------------------------- |
| `workspace:read`        | List approved workspaces.                                              |
| `accounts:read`         | List approved social accounts.                                         |
| `publications:read`     | Read and validate publications and lifecycle events.                   |
| `drafts:write`          | Create and edit drafts and renditions.                                 |
| `media:read`            | Read media metadata.                                                   |
| `media:write`           | Create, upload, and complete media upload sessions.                    |
| `publications:schedule` | Schedule a publication.                                                |
| `publications:publish`  | Publish a publication now.                                             |
| `publications:cancel`   | Cancel a scheduled publication.                                        |
| `events:subscribe`      | Create and inspect signed webhook subscriptions and delivery attempts. |

Unknown operations fail closed. Provider connection routes, account removal, billing, identity, administration, and arbitrary REST routes are never implied by these scopes.

## What an application sees

An application works with the accounts it was given, whichever surface it uses:

- It sees a post that has no destination yet, or at least one destination on a granted account. Other posts are left out of lists, totals, counts and search, and answer "not found". The destinations it was not given stay hidden in the posts it does see.
- Changing, scheduling, checking or publishing a post, and reading its history, needs every stored destination of that post, including ones the request omits or removes. Anything less answers `403` with `account_not_granted`. The check runs again in the transaction that makes the change, and before the answer to a repeated request is returned.
- Comments, conversations, analytics, Growth suggestions, link placements and background jobs are limited to the granted accounts. A job that names no account or post is not listed.
- Notes, media, tracked links and other material of the workspace are not tied to an account and stay available under the application's scopes. A note does not name a linked post the application cannot see.

`services/externalapps/account_grants.go` is the only place that decides this. `SeesAccount`, `SeesPost` and `SeesJob` are conditions for the query that reads. `RequireAccounts` and `RequirePost` refuse a change. `SeesEvent` answers for webhooks. Services take the actor of the request, and handlers read accounts through `requestAccounts`. People, browser sessions and manual API tokens hold no installation, so none of this applies to them.

Every MCP tool and every REST operation an application may call has an entry in `handlers/external_app_reach_test.go`. Add one with each new tool or delegated operation: a call aimed at an account the application was not given, or one line on why the tool touches no account. A missing entry fails the test.

## Signed webhooks

Create a subscription with `POST /api/v1/external-webhooks`. Choose one granted workspace, an HTTPS endpoint, and lifecycle event types. OpenPost returns the signing secret once.

Deliveries are durable jobs. The event record, delivery record, and queued job are created in the same database transaction. Retries use the normal bounded job policy, and the `(subscription_id, event_id)` constraint prevents duplicate enqueues. Delivery requests never follow HTTP redirects (a `3xx` response fails the attempt instead of forwarding the signed payload), and transport failures omit the subscription URL path and query from stored delivery errors, job errors, and the deliveries API.

An application receives events of the posts it can see. An event about one destination also needs that destination's account. OpenPost checks this when the event is recorded and again before every attempt, so removing an account or the workspace stops deliveries that are waiting. A delivery also stops when its post or destination no longer exists.

Each request includes:

- `X-OpenPost-Delivery`, the delivery ID;
- `X-OpenPost-Event`, the lifecycle event type;
- `X-OpenPost-Timestamp`, the timestamp used for signing;
- `X-OpenPost-Signature`, `v1=` followed by the lowercase HMAC-SHA256 digest.

Compute the HMAC over `<timestamp>.<raw request body>` with the signing secret, compare it in constant time, and reject stale timestamps before processing the event. Return any `2xx` status only after the event has been accepted durably.

Users can disconnect the whole application or remove one workspace in **Settings → Personal → Developer access**. Applications with `events:subscribe` can list subscriptions and recent delivery attempts through the typed API.

## Existing clients

MCP remains a protected-resource adapter with its existing `mcp:read` and `mcp:full` scopes and Client ID Metadata Document support. An external application registered or approved with `mcp:read` or `mcp:full` connects to `/mcp` too: its access token is an `mcp:*` token for the `/mcp` audience that stays tied to the installation. Revoking the installation revokes it, and the workspace and account grants chosen on the consent screen still apply. The token request must send no `resource` or `<base>/mcp`; any other value returns `invalid_target`. `mcp:read` stays read-only, and `mcp:*` cannot be combined with granular scopes in one authorization. Manual `api:*`, `mcp:*`, and `cli:full` tokens remain compatible. External application access uses `external:delegated` internally and cannot be created from the manual token form.

The generated [API Reference](api-reference.md) is authoritative for request and response bodies.
