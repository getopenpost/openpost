# Client reviews, Ideate and selected-draft scheduling

Publications remain the authored post inventory. These features add optional authoring and review paths without changing ordinary draft or publishing behavior.

## Ideate owns the web authoring dialog

`workspace-shell.svelte` mounts one lazy `ideate-host`. Navigation and the composer provide an entry context to `post-builder/ideate.svelte.ts`. `/ideas?build=` shows one stored build on the Ideas page through the same instance. `/ideate` only redirects to `/ideas` for links that notifications already saved.

The dialog keeps accepted server builds running when closed. Actor, workspace and entry identity fence subsequent mutations. Device session storage retains the input, idempotency key, build identity and exact pending option-edit requests. Server build records remain authoritative. A composer callback additionally compares its captured authorship before applying content. Undo includes account selection.

Four alternatives are competing versions of one post. A series contains complementary posts. Destination variants belong to one Publication. The controls and result copy must preserve these distinctions.

Series planning requests `series_count`, mutually exclusive with `option_count`. The maximum is three, matching the existing per-actor active-build bound. Planning returns fewer concepts when evidence is thin. It creates no child build or Publication. Each concept has editable direction, supplied evidence and source references. Generation reserves a deterministic child identity before enqueueing. Retries reuse that identity, and each child uses the source text frozen at planning time. Media content still crosses the existing media boundary. Failed or cancelled children can be retried individually.

A child uses the normal validated Builder writer, reviewer and option editor. Saving creates a draft with `metadata.series` containing its parent, item and item revision. Opening a child does not expose generic regeneration that would lose this origin. Edit the generated post directly, or return to a new series plan for new source material.

## Scheduling selected drafts

The batch scheduling endpoints preview dates and confirm them separately. They accept up to 20 selected Publications and a bounded date range. A preview cannot create jobs. Dates use workspace-local days and active posting slots or an explicit cadence. Nonexistent daylight-saving clock times are skipped; repeated clock times appear once. Existing authored dates are retained. Destination-specific schedules require individual scheduling. Before confirmation, each newly proposed date can be adjusted in the workspace timezone, and posts can be deselected without moving the remaining dates. Accepted attempts freeze their exact timestamps so a retry cannot reinterpret a lost response.

Confirmation uses the preview's exact timestamp and revision. Each post has a stable idempotency receipt scoped to principal, workspace and batch item. Authorization precedes replay, but lifecycle restrictions do not prevent replay of an item already delivered. A workspace transaction serializes placement checks, reserves metered usage, changes authored timing and invokes the canonical queue operation. Individual and batch scheduling share the atomic usage reservation. Failed items roll back independently. Retrying a partially completed batch never shifts dates or recreates successful jobs.

Same-series posts cannot share a workspace-local date, including posts already stored outside the current selection. Timing conflicts are checked again inside confirmation. Existing random dispatch delays remain separate from authored schedule times.

## Required client approval is explicit

The approver role can read workspace content, connect or reconnect accounts, and decide assigned reviews. It cannot author posts, disconnect accounts, administer the workspace or publish. An editor or admin explicitly sends a saved draft to one active client. Ordinary posts have no review requirement.

The submitted snapshot is immutable. The record also pins effective destination text, media, settings, account identity and provider policy fingerprints. This catches changes to inherited library media text even when no Publication edit occurs. The assigned active client can approve or request changes. Identical lost-response retries return the same submission or decision. Neither action creates delivery jobs.

A monotonic review epoch prevents editing and reverting from reviving a prior approval. Authored content, destination, media or setting changes invalidate approval and cancel pending primary jobs atomically. Timing changes invalidate approval when the submitted version included timing. An untimed submission permits the author to choose its first schedule later. In-flight writes cannot be recalled through an ordinary edit.

Queue admission and fresh provider send/resume paths require the current approval. Media uploads also revalidate approval, including YouTube and PeerTube uploads that can create a public video. Resumable adapters check before mutations while retaining read-only provider reconciliation. First comments are part of the submitted destination settings and are checked before their own provider call. Immutable delivery receipts may still be inspected, replayed and reconciled after reviewer removal; that does not authorize another provider write.

Automatic native reposts of reviewed posts are blocked because a new placement is outside the submitted version. Create a separate post and submit it instead. Explicit Inbox replies are separately authored conversation actions, not client-approved variants of the parent post. Delegated external-app credentials cannot call review operations; the existing operation allowlist fails closed. Human session and personal API-token callers remain subject to the same membership and reviewer checks.

## Review-only approver access

`workspaces.approver_review_only` (migration 0072, renamed in 0074, default false) confines members with the approver role. An admin changes it with `approver_review_only` on `PATCH /workspaces/{id}/settings`; every member reads it on the settings read and on app bootstrap. Each workspace in the workspace list also carries `review_only_access`, true when the caller is a confined approver there. The setting applies per workspace, so the same person can be confined in one workspace and an ordinary client in another.

The rule is enforced by `workspaceaccess.Authorize` and `AuthorizeStored`, not by individual handlers. A confined approver holds two levels only: `LevelApprove` and `LevelReview`. Every other level is refused, including `LevelRead` and `LevelConnect`, so an endpoint that was never considered for confined approvers is closed to them. `reviewOnlyKeepsLevel` is an allowlist; a level added later is refused until it is listed there. Personal API tokens resolve to the same member and get the same answer. An external application acts at administer level, which a client never holds.

`LevelReview` is the scoped read. Every role that reads the workspace holds it. An endpoint that asks for it, through `requireReviewScope`, must confine a confined approver to the review scope or to the caller's own records. The scope lives in `publicationauth/review_scope.go`:

- A post is in scope when the approver is the assigned reviewer of any review of it, pending or decided, or when its status is `scheduled`, `publishing` or `published`. Draft, ready and failed posts are out of scope unless assigned.
- A media file is in scope when it is attached to a post in scope, or appears in a version submitted to that approver.
- A post or file out of scope is answered as not found, the same as one that does not exist. Lists are filtered and their counts cover the visible rows only.

Endpoints a confined approver reaches: the workspace list, app bootstrap and workspace settings read; their own notifications; the post list and single post read; the reviews of a visible post, limited to those assigned to them; media file, thumbnail and poster reads; the review inbox, approve-all and the single decision. `TestReviewOnlyReachableEndpointsAreListed` fails when another file starts using the scoped read.

Every review response carries `requested_by_name`, the sender's display name or username, so the review page never needs the team list. It is empty when the sender has set neither; the email address is never used.

Only a signed-in browser session can turn the setting off, the same rule as `require_client_review`. An API or CLI credential can turn it on.

Notification producers address every active member of a workspace without a request, so `workspaceaccess.Authorize` never sees them. `notifications.createWithDB` asks `workspaceaccess.ConfinedToReview` and drops every workspace topic outside `reviewOnlyApproverTopics` for a confined approver, in-app and by email. A new topic stays private until it is listed there.

`internal/api/review_only_sweep_test.go` registers the whole router and calls every operation as a confined approver against a private draft, its media file, the workspace account and the admin. An operation must answer 403 or 404, or be listed in `reviewOnlySweepReachable` with the decision taken, or in `reviewOnlySweepNotExercised` when the generated request cannot get past validation, a fresh-password check or an unwired service. The second list is not proof of safety. The sweep does not cover the legacy Echo routes, MCP tools, or records whose fixture id is of another kind (prompts, social sets, media tags, workflows), which answer 404 either way.

Turning the setting on does not revoke anything already issued. Signed media URLs that were handed out earlier stay valid until they expire, and notifications delivered before the setting was turned on stay in the client's list.

## Review links

A review link lets someone approve without an account. `services/reviewlinks` owns it; `handlers/review_links.go` exposes it. Migration 0102 adds `review_links`, `review_link_events`, `publication_reviews.link_id` and `decided_by_name`, and `workspaces.allow_review_links`.

The link takes the place of the reviewer. A review sent through one has `link_id` set and an empty `reviewer_id`; everything else about the review, including the snapshot, fingerprints and epoch, is the ordinary record. Decisions go through `decidePublicationReviewTx` with a `reviewDecider`, so staleness, notifications and admission have one implementation.

`Link.Status` is the only rule for whether a link works. It ends when it is stopped, expires (14 days by default, 30 at most), or every version sent through it is approved. It also ends when its maker loses edit access or their membership changes in any way, because the link compares `workspace_members.updated_at` with the value at creation. None of these can be undone. A request for changes leaves the link open, and `resend-review-link` sends the next version through it. A post sent on to a named reviewer leaves the link.

Rules to keep:

- Only the SHA-256 of the 256-bit token is stored. The token travels in the URL fragment, `app.html` removes it before routing, and it is sent only in the body of the two public operations. It is returned once.
- Making or resending needs a browser session. Otherwise an API token or automation could make a link and approve its own posts.
- The public page gets `PublicSnapshot`, which copies named fields out of the submitted version. A new field stays private until it is added there. A post edited but not resent is `updating`: no content is returned and nothing can be approved.
- Media has its own signed address, bound to the link and the file. `MediaVisible` checks the link and the version on every read and the file is streamed, never redirected to a bucket, so stopping the link stops its media.
- Every decision names the review and epoch the person was shown. Anything else answers `changed` and records nothing.
- The typed name is not verified. Show it as plain text and say that it came through a link. `CleanName` removes control and direction characters.
- `review_link_events` keeps the time, action, typed name, version and link after a post is deleted. No IP address is stored. The shared rate limiter keeps short-lived hashes of its keys.

`allow_review_links` defaults to false and matters only with `require_client_review`. Without that requirement a link bypasses nothing, so links are available. With it, links cannot be made and approvals through one do not satisfy `RequireReview` until an admin turns the setting on from a browser session. Turning it off suspends open links rather than ending them.

## Upgrade and rollback

The [v7 baseline](backend.md#schema-and-upgrades) includes `publication_reviews` from v7 migration 158. `OPENPOST_CLIENT_REVIEWS_ENABLED` defaults to false. It controls new review requests. Existing reviews remain enforceable when it is off.

1. Keep review admission disabled while migrating and upgrading.
2. Drain and replace every old web process, worker and `all` process that can author or publish posts. Do not enable reviews during a mixed-version rollout.
3. Verify that all remaining processes run the review-aware revision, then set `OPENPOST_CLIENT_REVIEWS_ENABLED=true` on web and `all` processes.
4. Verify a pending review blocks queueing and that an approved test draft can be scheduled.

For rollback, disable new review admission first. Continue running review-aware workers for existing reviewed posts, or stop delivery entirely. Do not roll back to a binary that ignores review state while reviewed posts remain publishable. Keep the additive schema and immutable review history.
