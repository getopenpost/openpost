# Platform Adapters

Provider integrations live in `apps/server/internal/platform/`. See [the adapter registry](../../apps/server/internal/platform/registry.go) for the current provider builders and instance-specific adapters. At startup, each process builds the configured adapters with `platform.BuildAdapterRegistry` and shares one [account registry](../../apps/server/internal/platform/account_registry.go) across its handlers and services.

Use `Registry.ForAccount` for native accounts and `Registry.Publisher` when the caller also supports installation credentials such as Telegram. Keep connector installations on their own path. `AccountProviderKey` identifies the network, server or login mode. The configured catalogue supplies connection choices. It does not need to list every server a customer uses.

The registry builds instance adapters on demand and keeps up to 256 in memory. Web and worker processes can resolve newly connected servers independently. For Mastodon and Pixelfed, only a connection request can register an app. Lookups check stored credentials and block status even on cache hits. The account selects the network, so accounts on the same server can share registration credentials without changing one another’s adapters. The default HTTPS port is optional, including for registrations stored with `:443`.

Publishing uses the base `platform.Adapter`. Other features use optional interfaces:

- `AnalyticsAdapter` reads account and post results.
- `CommentAdapter` and `EngagementAdapter` read and manage comments.
- `MessagingAdapter` reads account inboxes after a workspace editor turns sync on.
- `AccountSelectionAdapter` lets a user choose a Page, Instagram account, or YouTube channel after OAuth.
- `AuthorizationGrantDescriber` identifies the non-secret provider project and execution mode that issued a credential.

Keep these interfaces separate. A network can support publishing without supporting every read or moderation action.

## Reading posts for copying

[Copying new posts](copying-new-posts.md#what-each-network-tells) lists which networks can be read and what each one leaves out. These rules are for writing a reader.

Resolve `AuthoredPostReader` through the account adapter or the connection's `FeatureResolver`. Check `AuthoredPostSupport` and the account's grants before reading. Keep the opaque `ListAuthoredPosts` position per account and continue while `More` is set. The position moves past everything the read saw, also past posts it left out, and one odd post never stops a list. Use only a fresh `ReadAuthoredThread` result for a copy.

What the network cannot tell belongs in `AuthoredPostSupport`: `AudienceUnknown`, `NeedsReview` and a `Note` for people. Callers read it each time and store none of it. Where a network usually names the audience, a post without one counts as limited. Name files by their ID. Media URLs are for the download and never stored or logged.

Every part must belong to the account and trace back to the original through the author's own replies. A conversation ID alone cannot establish that chain. Match the root ID and provider-confirmed aliases against publication receipts. Keep mention offsets in UTF-8 bytes after expanding links.

- Bluesky reads [repository records](https://docs.bsky.app/docs/api/com-atproto-repo-list-records) in descending key order. The AT URI survives an edit. Fetch original [blobs](https://atproto.com/specs/blob) from the account's server.
- Mastodon and Pixelfed use account statuses and the [status context](https://docs.joinmastodon.org/methods/statuses/#context). Keep the content warning separate from the body. A preview image cannot replace a missing file.
- X charges for what an answer contains, and nothing for an error. Fill `BilledPosts`, `BilledMedia` and `BilledUsers` on every return, also when a later request failed. The first [edit history ID](https://docs.x.com/x-api/posts/lookup/integrate) identifies the post.
- Threads names owned replies in the [conversation](https://developers.facebook.com/documentation/threads/retrieve-and-manage-replies/replies-and-conversations). Read their full attachments separately.
- The [Zernio external posts list](https://docs.zernio.com/v2/external-posts/list-team-external-posts) holds what its last sync brought. It has whole texts and every picture, but no audience, poll, quote or further part of a thread.

## Asynchronous publication and recovery

Upload completion, processing readiness, and publication confirmation are separate provider states. Follow the endpoint's protocol when deciding which state permits the next write. Facebook Reels and video Stories finish the upload before processing begins; Instagram and Threads containers process before publication.

Checkpoint provider-issued receipts through `PublishRequest` and the durable `services/providerwrite` owner. Implement `PublishResumer` for resumable compound writes or `PublishRequestReconciler` and `PublishReconciler` for read-only confirmation. Check provider-confirmed publication before replaying a finalization step from an older checkpoint. A finish acknowledgement or completed upload alone never proves publication.

LinkedIn's HTTP 426 `NONEXISTENT_VERSION` comes from its gateway before the endpoint runs, so `linkedInREST` may send the same request again with an older API version. Send every `api.linkedin.com/rest/` request through it. Never compute a provider's API version from the date without such a check: months get skipped, and `AddDate` on the 31st can land in the wrong month.

### Refused, or unknown

An irreversible write is recorded as failed only with proof that nothing went live. Everything else is unknown: OpenPost looks it up when the network allows, asks a person when it does not, and never sends it again on its own. Instagram has answered `media_publish` with HTTP 429 and published the post anyway, so an error status is not proof by itself.

`internal/platform/refusal.go` is the only place that marks a write refused, and a test fails when other code does. Return one of its results:

| What happened                                                                                          | Return                                                   |
| ------------------------------------------------------------------------------------------------------ | -------------------------------------------------------- |
| Preparation failed before the irreversible call                                                        | `NotSentResult`, or `NotSent` when only an error returns |
| The network answered the irreversible call with a refusal (`ErrorProvesRefusal`)                       | `RefusedResult`                                          |
| The network itself reports the submitted post failed, rejected or expired                              | `ReportedFailureResult`                                  |
| The saved progress cannot be read, or the network has no lookup                                        | `UnreadableCheckpointResult`                             |
| A lookup failed, or a step after the post was accepted failed                                          | wrap the error in `NotAboutWrite`                        |
| Anything else: timeout, dropped connection, 408, 409, 5xx, unreadable answer, duplicate-content answer | the error with what you know; the fence keeps it unknown |

A 429 proves a refusal, so ordinary rate limits keep retrying. The exceptions are Meta's publish calls, where it is unknown.

A later step never turns a live post into a failure. Keep the post ID and name the refused step in `RefusedParts`, which the author sees on the destination. Where the network lets the client choose the post's key, as Bluesky does, save the key before sending so a lost answer can be looked up.

A post can stop being wanted while it waits. A follow-up must not go out once its workflow run was cancelled or has failed. An adapter that publishes what it prepared earlier, as Threads does, or sends again what the network does not have, as Bluesky does, asks `PublishRequest.MaySend` right before the call, after its own lookups, and again before it repeats a call the network refused. The write then ends as not sent.

A worker can lose its job while it waits for the network. From then on only the worker that holds the job records a refusal, progress or an unknown outcome. A late one gets `providerwrite.ErrSuperseded`. A live post is always recorded, also over a refusal, because it stays true.

`publish_conformance_test.go` runs every registered publisher through these cases. A new network needs a scenario there. `capabilities.TakesReplies` must name exactly the networks whose scenarios send a reply.

### Answers to comments

The Inbox enters its write fence before it calls `CommentAdapter`. Where an answer is a post of its own, go through `publishCommentReply`. It marks an error from before the adapter's irreversible call as `NotSent`, so the person can send the answer again.

It also sets `PublishRequest.AnswersComment`. Such an answer stays with the people who can read the comment, and reaches the person who wrote it. Mastodon and Pixelfed publish to everyone when a post names no audience, and Mastodon tells only the people a post mentions, so both read the comment first. Parts of a thread and follow-ups under our own post leave it unset and keep the audience and channel of that post.

Every reply names the post it answers in its request, and the conformance suite checks that. `PublishRequest.ContinuesPost` marks a later part of the same post instead: a Discord bot sends that as the next message, not as a reply. Discord webhooks cannot reply at all, so there a follow-up is the next message too.

### Upload targets, streaming, and remote limits

- Provider-returned upload URLs (such as resumable session `Location` headers or pre-registered upload URLs) must be validated into an unexported `uploadTarget` before any credential-bearing upload request is sent. `uploadTarget` rejects embedded URL credentials, pins PeerTube uploads to the connected instance's scheme, host, and port (resolving relative and `//host/path` references against the instance), and restricts hosted providers to HTTPS on their documented upload hosts without following redirects.
- Media uploads stream with known lengths (`DoMultipart` and `mediaSpool` / `newMediaPart` in `media_source.go`) instead of copying media files into memory.
- Capability limits reported by remote servers (such as Mastodon or PeerTube instance limits) can lower or raise defaults up to OpenPost's own upload and streaming ceilings in `internal/providerlimits`.
- `upload_security_conformance_test.go` verifies that every adapter using a provider-returned upload address refuses foreign hosts without sending credentials and that every registered publisher handles a large generated media stream within a small allocation budget.

Automatic publication reconciliation ends 24 hours after the original send, using the persisted `sending_started_at` or the legacy attempt's `created_at`. Polls and worker restarts do not extend that window. TikTok inbox delivery waits for the user and has a 30-day window, matching native-import identity deferral. Provider-owned schedules are exempt from the processing window. Expired outcomes require manual resolution, retain their provider receipts, and never authorize a new upload or publication automatically.

Pending publication checks keep posts and variants in `publishing`; they do not emit failure or retry lifecycle events. Confirmed failures and exhausted reconciliation produce actionable errors.

YouTube upload finalization retains the uploaded video ID while publication waits for `processingStatus=succeeded` or `uploadStatus=processed`. Private and unlisted choices remain valid; an accepted future `publish_at` remains a provider schedule. X media processing makes at most three additional status reads per invocation, within one minute and the stored media expiry, then yields for durable reconciliation without repeating the upload or `FINALIZE`.

YouTube thumbnail uploads spool the image once and reopen the same bytes if the upload endpoint redirects the POST. Profile refreshes count avatar downloads against the consenting user, then the OAuth grant, falling back to the Workspace for older connections without a grant.

## Provider app configuration

Provider app credentials are normalized into `platform.AppConfig` before startup builds the adapter registry. Self-hosted installs can use legacy env vars or `OPENPOST_PROVIDER_APPS`; hosted/operator-managed installs can store encrypted rows in `provider_apps`.

Instance admins can manage encrypted database rows through:

- `GET /api/v1/admin/provider-apps`
- `POST /api/v1/admin/provider-apps`
- `DELETE /api/v1/admin/provider-apps/{id}`

The write API encrypts `client_secret`, never returns stored secrets, and reports `requires_restart: true` because adapter changes are applied on server startup. If `client_secret` is omitted on update, the existing encrypted secret is preserved.

## Account selection

Most providers can save a connected account directly after OAuth profile lookup. Some larger platforms need a second step:

- Facebook uses this flow to select a Page and save the Page token.
- Instagram uses this flow to select a connected Business or Creator account behind a Facebook Page.
- YouTube uses this flow to select a channel and preserve the Google refresh token.

Adapters for those providers should implement `platform.AccountSelectionAdapter` in addition to the base adapter. The OAuth callback stores encrypted pending tokens in `oauth_account_selections`, redirects with `status=selection_required`, and exposes:

- `GET /api/v1/accounts/selections/{connection_id}` for non-secret account/page/channel options.
- `POST /api/v1/accounts/selections/{connection_id}/complete` to resolve the selected option and save the final account through `AccountSaver`.

Do not store page/channel access tokens in selection options. Keep secrets in the encrypted pending token row or fetch provider-specific page tokens during `SelectAccount`.

Pending selections preserve both access-token and refresh-token expiry. The authorizing provider subject is resolved before selection so destinations created from one authorization can share the correct grant without treating a Page or organization ID as the authorizing user.

## Verified identity

`AccountSaver` takes a `platform.Identity`, never an account ID as text. Its fields are private, and only the checks in `internal/platform/identity.go` and Bluesky sign-in create one, from the provider's answer to the same credential that will be stored. Usernames and avatars travel beside it and cannot change it.

| Check                   | Use it for                                                                           |
| ----------------------- | ------------------------------------------------------------------------------------ |
| `VerifyProfile`         | An OAuth token that connects its own account                                         |
| `VerifyLogin`           | A username and secret                                                                |
| `VerifySelection`       | A Page, channel or organization from the list the provider returned for this sign-in |
| `VerifyChannel`         | A channel a bot credential belongs to                                                |
| `BlueskySignIn.Connect` | Bluesky, where the DID document decides which server may speak for an account        |

`identityScopes` says who assigns each provider's account IDs. If people choose the server, the provider is instance-scoped and the same ID on two servers is two accounts. `TestEveryProviderClassifiesItsIdentity` compares that with the registered adapters and fails for a provider that is missing.

Reconnecting replaces credentials only for the same provider, ID and server. The one exception is a Bluesky account whose DID document names its new server. A refresh that answers for another account is an error.

`CanonicalServerURL` gives every server one spelling, for adapter keys and for comparing accounts. Older rows may hold another one, so compare through `Identity` or `AccountProviderKey`, not with the raw column. Reconnecting keeps the stored spelling, because saved posts name their destination by it.

Bluesky calls that carry a password or token never follow a redirect. Identity lookups carry neither, and may follow up to five checked ones.

## Saved authorization grants

`oauth_grants` holds the encrypted credentials. `social_accounts.oauth_grant_id` links each destination to its grant. The legacy account token columns remain for compatibility. Keep them empty on writes and read credentials from the grant.

The grant records the workspace, provider, provider project, authorizing subject, instance, execution mode, scopes, both expiries, token type and version, consent and validation state, non-secret authorization evidence, refresh lease state, and revocation metadata. `AccountSaver` reuses a grant only when its normalized workspace/provider/project/subject/instance/execution authority matches the new connection. A destination reauthorized under another authority moves to a new grant without rotating credentials for its siblings.

Credential refresh is grant-scoped. `TokenManager` acquires an expiring refresh lease, calls the provider outside a database transaction, and persists rotating access and refresh tokens with a token-version compare-and-swap. Sibling requests wait for that version change instead of exchanging the same rotating refresh credential again. Revocation clears both encrypted tokens, increments the version, releases the lease, disconnects the grant's destinations, and cancels its pending refresh job. Every runtime account-to-grant lookup and sibling update also requires the same workspace, so a corrupt cross-workspace reference fails closed.

The removal APIs have intentionally different effects:

- `DELETE /api/v1/accounts/{account_id}` disconnects one destination only. It returns a conflict for the final active destination so it cannot leave an unused live grant and refresh job.
- `DELETE /api/v1/accounts/{account_id}/grant` removes OpenPost's saved credential and disconnects all destinations using it. It does not call the provider's revocation API; clients must describe provider-side revocation separately.

PostgreSQL uses the same grant-row update as the refresh/disconnect serialization point. Keep the `OPENPOST_TEST_POSTGRES_URL` concurrency tests green when changing lease, rotation, disconnect, or migration behavior.

## Provider settings and their rules

The capability catalogue in `internal/capabilities/` owns every provider setting. The web dialog, mobile readiness, API, CLI and MCP all read it, and the server validates against it. A provider whose settings need more than a few lines keeps them in its own file there (`tiktok.go`). Don't add provider-specific UI for a rule the catalogue can express. Express interactions between settings with the generic fields on `SettingDefinition`:

- `dependencies` shows a setting only while all its conditions match. `conflicts` rejects a value while any of its conditions match.
- `parent` nests a boolean under another boolean. The parent counts as on while any child is on, so posts saved before the parent existed keep their choices. Clients clear the children when the parent turns off.
- `disabled_when` with `disabled_reason` blocks turning a setting on. `option_rules` blocks one choice of a select, including choices from an `options_source`.
- `requires_any_of` with `requires_any_of_message` requires at least one listed boolean while the toggle is on.

Provider copy that must appear verbatim goes in `Capability.Notices`, placed next to a setting, beside the publish action, or after a successful publish. Its `dependencies` decide when it shows. When you retire a setting key, accept it through `legacySettingSupported` so stored posts keep validating.

## Adding a new platform

- [ ] Add the provider under `apps/server/internal/platform/`
- [ ] Implement the publishing adapter
- [ ] Add the provider to `identityScopes`, and give the adapter an `InstanceURL` method if people choose its server
- [ ] Add its scenario to `publish_conformance_test.go`, so lost answers and refusals are told apart
- [ ] Add only the optional analytics, comment, inbox, or account-selection interfaces the platform supports
- [ ] Implement `AccountSelectionAdapter` if OAuth needs page, account, or channel selection
- [ ] Implement `AuthorizationGrantDescriber` with a stable non-secret project ID and execution mode
- [ ] Register the adapter in `registry.go` and wire its configuration into server startup
- [ ] Add env vars to `.env.example`
- [ ] Add the frontend connect flow
- [ ] Add the platform icon
- [ ] Add provider docs
- [ ] Add tests or a manual test checklist
