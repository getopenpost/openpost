# MCP And ChatGPT App

This page is for MCP implementation and protocol details. For setup-oriented user docs, see [AI assistants](https://openpo.st/docs/mcp).

OpenPost exposes an authenticated MCP foundation at:

```txt
POST /mcp                        # everyday core tools + search/query/execute (default)
POST /mcp?tools=video,publishing # core tools + chosen groups + search/query/execute
POST /mcp?tools=all              # every canonical operation directly
POST /mcp/code                   # compact search/query/execute catalog only
```

The endpoint is JSON-RPC over HTTP and requires a bearer token:

```http
Authorization: Bearer <jwt-or-api-token>
```

OpenPost accepts MCP `ping` requests and Streamable HTTP JSON-RPC
notifications. Successful tool calls retain their human summary and append the
serialized `structuredContent` as a JSON text block for text-only clients, as
recommended by the [MCP specification](https://modelcontextprotocol.io/specification/2025-06-18/server/tools#structured-content).
Private `_meta` values, including upload credentials, never enter that text.

Notification POSTs such as `notifications/initialized` return
HTTP `202 Accepted` with no response body.

MCP limits each JSON body to 12 MiB. A larger declared length returns HTTP
`413` before the request waits for memory. When the length is unknown, the
server reserves 12 MiB while reading and keeps only the actual body size
during the tool call. Requests can wait up to five seconds for capacity.
A full queue or a wait that times out returns HTTP `429`.

ChatGPT Apps-compatible clients can also discover and load the scheduler and
local-upload widget resources:

```txt
resources/list
resources/read ui://widget/openpost-scheduler-v1.html
resources/read ui://widget/openpost-local-upload-v1.html
```

The widget is a self-contained `text/html;profile=mcp-app` resource. The
read-only `render_scheduler_widget` tool points at that resource through
`_meta.ui.resourceUri` and `_meta["openai/outputTemplate"]`, then passes
structured OpenPost data into the widget for rendering.

OpenPost emits the standard MCP Apps keys under `_meta.ui` and keeps legacy
ChatGPT aliases mirrored under `_meta["openai/..."]`. For example, widget CSP
uses camelCase `connectDomains` and `resourceDomains` under `_meta.ui.csp`,
while `_meta["openai/widgetCSP"]` keeps the snake_case alias expected by older
ChatGPT clients. The scheduler render tool is model-visible. The local-upload
widget calls an app-only ticket tool whose credential stays in result `_meta`
and is never placed in model-visible structured content.

For ChatGPT Apps and other OAuth-aware MCP clients, OpenPost also publishes
protected-resource and authorization-server metadata:

```txt
GET /.well-known/oauth-protected-resource
GET /.well-known/oauth-protected-resource/mcp
GET /.well-known/oauth-protected-resource/mcp/code
GET /.well-known/oauth-authorization-server
```

The `/mcp` protected-resource identifier deterministically maps to the metadata
path ending in `/mcp` under RFC 9728. The root protected-resource path remains
available because MCP authentication challenges name it explicitly. Both paths
describe the same `https://app.openpo.st/mcp` resource on Hosted. The compact
endpoint shares that OAuth resource and audience. Authorization-server metadata
advertises RFC 9207 issuer identification, and approval and denial redirects
include the exact discovery issuer as `iss`.

OpenPost also publishes its experimental MCP Server Card at
`/.well-known/mcp/server-card.json` and `/mcp/server-card`. The card describes
the real Streamable HTTP endpoint and supported protocol versions. OAuth details
remain in the RFC 9728 metadata instead of a card-specific auth object.

The default `/mcp` endpoint advertises the everyday core operations directly
plus `search_operations`, `query_operation`, `execute_operation`, and the Apps
widget renderers, keeping the initial tool listing under 12,000 tokens. Every
canonical operation declares one group (`core`, `publishing`, `ideas`, `inbox`,
`links`, `media`, `video`, `image`, `styles`, `insights`). Clients can pass
`?tools=all` to list every canonical operation directly, or
`?tools=video,publishing` to add groups on top of the core set; unknown group
names return HTTP `400` with a JSON-RPC `-32602` error listing every valid
group. OAuth resource validation normalizes `/mcp`, `/mcp/`, `/mcp?tools=...`,
`/mcp/?tools=...`, `/mcp/code`, and `/mcp/code/` to the same canonical
`https://<host>/mcp` protected resource and token audience without widening
access.

`/mcp/code` stays the compact routing-only surface: `mcp:full` clients receive
`search_operations`, `query_operation`, `execute_operation`, and the Apps
widget renderers. `mcp:read` clients receive read-only operations and
`search_operations` / `query_operation` without `execute_operation`; search
results and prompt discovery are filtered to read-only operations.
`search_operations` accepts plain-language phrases, an optional `group` filter,
or `"what groups are there"`, searches both OpenPost operations and Video
Editor commands (including live commands from an open editor and instructions
for calling them via `video_edit`), ranks with rare-word weighting and
synonyms, notes which commands require an open editor, and returns bounded
schemas for the top matches so one search stays under ~2,500 tokens.
`query_operation` accepts only catalog operations guaranteed to be read-only;
`execute_operation` accepts only state-changing or external-action operations.
Both delegate through the existing authorization, workspace-scope, schema
validation, quota, and audit path. Large `outputSchema` definitions are omitted
from `tools/list` while remaining enforced server-side and available via search.

Closely related editor operations with the same safety level are joined into
single canonical tools (`media_analysis`, `scene_analysis`, `editor_history`,
`editor_job_status`, `editor_job_cancel`, `library_read`, `library_manage`,
`style_read`, `style_manage`, `preferences_manage`). Read-only and
state-changing operations are never mixed in one tool. Every replaced tool name
remains callable as an unlisted alias with its original schema and safety
enforcement. Every canonical operation also remains callable by name whether
listed in `tools/list` or not.

The Apps widgets remain directly advertised because their OAuth metadata and
`_meta.ui.resourceUri` are needed by Apps-compatible clients to load the output
template. Previously advertised operation names remain callable for cached
clients. The old `search`, `query`, and `execute` aliases also remain callable
but are not advertised. Clients using `/mcp/code` should discover operations
with `search_operations` and invoke them through the returned `query_operation`
or `execute_operation` path. Cached direct descriptors keep their
operation-specific safety annotations and do not weaken the generic tool
boundary.

OAuth-aware clients can start account linking at the browser authorization page,
then exchange the returned code for an MCP-scoped bearer token:

```txt
GET /oauth/authorize
POST /oauth/token
```

The authorization request can ask for `mcp:read` or `mcp:full`; omitted scope defaults to `mcp:full`. The approval page can bind the resulting token to the current workspace. A
workspace-scoped token can only list that workspace and MCP tools reject any
request whose `workspace_id` targets another workspace. Manual tokens created in
Settings support the same optional workspace boundary.

Exchange checks the approver’s workspace access and organization token policy again.
Each tool checks the caller’s current role before acting.
If access has changed or the approved token would already have expired, the
code is spent and the client must request approval again.

Desktop MCP clients can use the local stdio proxy from the CLI module:

```sh
openpost --profile local auth login https://your-openpost-host.example
openpost-mcp --profile local
openpost-mcp --profile local --tools video,publishing
```

The proxy loads the same OpenPost CLI profile and token, then forwards MCP
JSON-RPC frames to the remote `/mcp` endpoint (appending `?tools=...` when
`--tools` is supplied). Remote clients that prioritize a small initial context
can use the default `/mcp` or `/mcp/code`. The proxy uses the MCP standard's
newline-delimited JSON framing on stdin/stdout, accepts legacy `Content-Length`
framing from older clients, advertises both Streamable HTTP response types, and
forwards the negotiated `MCP-Protocol-Version` on later requests.

### Connected editor tools

The Image and Video Editors register a short-lived session while an editable
project is open in a signed-in browser. Codex CLI, Claude Code, and other MCP
clients can connect to the existing `/mcp` endpoint with OAuth or a workspace
scoped `mcp:full` token. No OpenPost desktop runtime is required. Start with
`editor_sessions` and `editor_reference`, then read `editor_context` and the
relevant `timeline_inspect` or `image_inspect` output. The stable project, item,
page, layer, and session IDs in those results are the targets for edits.

`media_library` lists all Video Project sources, even those not on the timeline.
`media_inspect` reads source metadata and available transcript words;
`media_analyze` starts the editor's local source transcription and
`media_analysis_status` reports its progress or result. Use
`media_analysis_cancel` to stop a running transcription.
`media_frame` decodes a source frame; `media_storyboard` samples up to 48
source-video frames into a labelled contact sheet, and `preview_storyboard`
does the same for the composed sequence. None of them proves what happens
between samples. `audio_analyze` measures one source's tempo, loudness, timer
beeps, evenly spaced intervals and quiet ranges, and `media_parts` splits a
long fixed-camera recording where the movement changes and shows a clip from
each part; repeat either call while it reports `running`. `preview_render` returns an actual
composited Video Editor frame or rendered Image Editor page as bounded JPEG
image content. The preview requires the current revision and does not move the
user's view. `editor_reveal` explicitly selects an item or layer or moves the
playhead when the user wants to follow the agent's work.
For audio-capable MCP clients, `preview_audio` renders up to four seconds of
the actual Video Editor timeline mix as WAV content at the current revision.
The Hosted assistant does not receive that audio because its configured model
input path currently supports images, not audio.

`scene_analysis_status` checks cached visual analysis. `scene_analyze` starts
the editor's cancellable local scene detection and captioning for a named
source; `scene_analysis_cancel` stops it. `scene_inspect` returns bounded source
ranges and descriptions. `scene_search` ranks available captions by keyword
and fuzzy text, and reports sources without analysis or captions. Long shots
can change between detected cuts, so use `media_storyboard` or `media_frame`
inside a candidate range before making a precise claim.

`video_edit` and `image_edit` require only typed actions while one editor of
that kind is open. `workspace_id`, `session_id` and `project_id` choose between
several, `expected_revision` rejects the edit when someone changed the project
since, and a stable `request_id` makes a retry after a lost reply safe. A
changed request with that key is rejected.
Each batch commits as one undoable change. Edits run in the open browser
and appear in its existing timeline or canvas. Video actions run the editor's
registered commands (`editor_reference` with `kind: "command"` lists them with
JSON Schema arguments), up to 50 per batch, with `$1.id`-style references to
earlier results. `project_create` and `project_open` move one tab through many
projects; see `docs/specs/editor-agent-mcp.md`.
`export_start` renders the active Video Editor sequence as MP4 or WebM into
the Video Project's export storage, or one Image Editor page as PNG, JPEG, or
WebP into Workspace Media. It returns an `export_id` immediately. Poll
`export_status` (with `wait_seconds` for a long export) for progress and the saved file path or Media ID, and use `export_cancel` to
abort a running job. The result records the revision rendered, even if the
user continues editing. These interactive jobs require the browser to remain
open; their progress records are held in that browser session.
The browser must retain edit access to keep its session open. Before
delivering a request or accepting its result, the relay also rechecks the
caller's access to the operation. If a caller loses access, the relay skips
that request and keeps the editor connected. You can always close your editor session.
A new login opens a new session. Reconnect open editors after an upgrade.
The browser owns original local files. Source frames, rendered previews, and
short audio previews can cross the relay as bounded media results; transcript words and scene captions
can cross as bounded text results. The paid Hosted assistant may send these
results to its configured model provider. The relay does not store original
project files. Source transcript search reports missing
analysis coverage, so an empty match list is not proof that speech is absent.
`editor_work_status` and `editor_work_cancel` distinguish pending work from a
committed edit.
`editor_history_inspect`, `editor_history_undo`, and `editor_history_redo`
operate only on the latest agent change when its revision still matches.

`library_search` and `library_inspect` expose the existing libraries, favorites,
recipes, explicit text slots and asset dependencies. `library_apply` requires the
inspected content version and creates independent undoable content.
`library_save` saves only at the user's explicit request. Device-local video
recipes and fonts remain available only on that device; synced favorite metadata
does not sync their files.

`style_capture` records authored typography and palette at a revision.
`style_preview` renders a copy without changing the live document.
`style_list`, `style_inspect`, `style_save` and `style_archive` manage immutable
style versions. `preferences_get`, `preferences_set` and `preferences_remove`
manage explicit personal rules and shared project rules. A correction alone does
not create a persistent preference. Manual library choices across three distinct
projects can rank suggestions, with learning off and reset controls in Assistant
Preferences. Agent outputs do not count as those choices.

The built-in Assistant uses these same operations through the configured AI
adapter. Hosted requires a signed-in editor with the existing paid-plan
entitlement. Self-hosted instances use their configured provider key and model.
External MCP has ordinary workspace authorization and no OpenPost inference
charge. Built-in provider attempts are durably recorded before response parsing;
unknown usage remains unknown. This delivery adds no account quota.

When the browser closes or stops polling, the session expires. Queued requests
fail with `editor_disconnected`; a leased request becomes `indeterminate`
because its edit may have committed before the reply was lost. Inspect the
project and receipt before submitting a new request key. Open the project
again and start from the new session and revision. A connected-browser
operation is interactive; future Workflow editing nodes need a durable
headless executor and must not depend on these sessions. See
[the editing contract](../specs/editor-agent-mcp.md).

Recent MCP tool calls are available under **Settings → Personal → Developer access**. The same data is exposed to authenticated API clients at:

```txt
GET /api/v1/mcp/activity?limit=20
GET /api/v1/mcp/activity?workspace_id=<workspace-id>
```

## Errors

JSON-RPC errors are reserved for protocol failures: malformed requests
(`-32600`, `-32700`), unknown tools or operations, arguments that do not match
the tool's input schema (`-32602`), and a server result that breaks the
advertised output schema (`-32603`).

A failure while a tool runs is a tool result with `isError: true`, as the [MCP
specification](https://modelcontextprotocol.io/specification/2025-06-18/server/tools#error-handling)
recommends, so the model can read it and recover. The first text block is the
human message; the second repeats it as JSON with a stable code:

```json
{
  "content": [
    {
      "type": "text",
      "text": "this action needs edit access to this workspace"
    },
    {
      "type": "text",
      "text": "{\"error\":{\"code\":\"workspace_role_required\",\"message\":\"this action needs edit access to this workspace\"}}"
    }
  ],
  "isError": true
}
```

Codes match the REST problem `code` where both surfaces share a check:
`workspace_id_required`, `workspace_access_denied`, `workspace_role_required`,
`workspace_outside_token_scope`, `not_found`, and the post command categories
`invalid_input`, `revision_conflict`, `invalid_lifecycle_state`,
`provider_readiness` and `temporary_unavailable`. A state-changing call with
an `mcp:read` token returns `insufficient_scope`. Other failures use
`invalid_arguments` or `internal_error`. Error results carry no
`structuredContent`.

## Advertised tools

`/mcp` advertises the discoverable operations below with their exact schemas.
`/mcp/code` advertises this compact routing surface:

- `search_operations`: accepts a plain-language capability query and returns up
  to ten matching operation definitions with their exact input/output schemas,
  safety annotations, and an `executionTool` routing field.
- `query_operation`: accepts a read-only `operation` returned by
  `search_operations` plus its `arguments`. The server rejects every mutation
  before dispatch.
- `execute_operation`: accepts a state-changing or external-action `operation`
  returned by `search_operations` plus its `arguments`. The server rejects every
  read-only operation before dispatch so clients can require approval for this
  tool as a whole.
- `render_scheduler_widget`: renders structured OpenPost scheduler data in the
  ChatGPT Apps widget and stays directly visible for UI resource discovery.
- `render_local_media_upload`: opens a local file picker for a selected
  workspace. Its app-only ticket tool is hidden from the model.

For `mcp:read`, `tools/list` omits `execute_operation`, `search_operations` omits mutation results, and direct or cached mutation calls are rejected before dispatch. Read-only connections receive only the `review_schedule` prompt; prompts that create or adapt work require `mcp:full`.

Example discovery and execution calls:

```json
{
  "name": "search_operations",
  "arguments": { "query": "list connected accounts" }
}
```

```json
{
  "name": "query_operation",
  "arguments": {
    "operation": "list_accounts",
    "arguments": { "workspace_id": "workspace-id" }
  }
}
```

Mutation discovery uses the same shape with `"name": "execute_operation"`;
clients should use the `executionTool` returned by `search_operations` rather
than infer safety from an operation name.

### Why the delegated tools do not evaluate JavaScript

Cloudflare's full [Code Mode pattern](https://developers.cloudflare.com/agents/model-context-protocol/codemode/)
runs model-written JavaScript in an isolated Worker, blocks direct outbound
network access, and exposes only a host-controlled request function. OpenPost's
portable Go binary does not currently include an equivalent sandbox or
pause/approval runtime. Evaluating model-written code in the application process
would create an avoidable security and resource-exhaustion boundary.

The current `search_operations`/`query_operation`/`execute_operation` design
takes the part that produces the immediate context saving—progressive schema
discovery—while delegating each operation to the existing typed handler. A
future sandboxed or declarative batch executor can add loops, filtering, and
multi-operation composition without collapsing the hard read/mutation safety
boundary.

## Discoverable operations

- `list_workspaces`: returns the workspaces available to the authenticated user.
- `list_provider_catalog`: returns provider launch status so assistants know which platforms are available, need server configuration, or are still planned. Then call `list_accounts` for workspace destinations and `get_provider_readiness` for account-scoped checks.
- `list_accounts`: returns active social accounts for a workspace. Pair with `list_provider_catalog` for platform availability and `get_provider_readiness` before scheduling.
- `resolve_publishing_capabilities` checks the draft segments against the selected accounts in a workspace. Send `workspace_id` alongside the fields of the HTTP capability request.
- `search_account_publishing_options` loads the choices for an account setting's `options_source`. Supply the workspace, account, source and any relevant search or format context. Both tools check current account grants before contacting a provider.
- `list_jobs` returns job summaries without raw payloads. Filter by workspace, status, publishing category or run time. Cursor pages omit a fresh count and report zero.
- `list_media`: returns workspace media attachments in newest-first order with an opaque `cursor` input and `has_more`, `next_cursor`, and `total_count` outputs. Defaults to 20 items per response, up to 100.
- `get_provider_readiness`: returns provider configuration, account, app-review, and public-media readiness checks. Start from `list_provider_catalog` for platform availability, then `list_accounts` for the destinations these checks evaluate.
- `create_post`: creates a format-first post with variants and destination-specific settings.
- `list_posts`: lists format-first posts for a workspace. Use `created_from` and `created_before` to filter by creation time. For a schedule, use `calendar_order` or both calendar bounds. Calendar results use offsets and run earliest first. Each item includes a safe failure summary (`failed_variant_count` plus the curated `error_kind`, `error_action`, and `error_message` of the first failed destination); raw provider response bodies are never exposed. `status` and `content_profile` accept only their documented enum values so typos fail with `-32602`. Failed destinations name `get_post` for delivery detail and `retry_failed_variants` for safe retries.
- `get_post`: returns a post with its destination variants and delivery state.
- `update_post`: updates editable source fields, schedule time, and an optional random-delay range while preserving omitted values.
- `set_post_variants`: replaces a post's destination-specific outputs and media roles.
- `reply_to_variant`: queues an explicit provider reply immediately or at a requested time.
- `validate_post`: validates a post before scheduling or publishing. Inspect `issues` for field and destination details. Blocking issues also fail schedule and publish dry runs.
- `schedule_post`: schedules an existing post. The saved random-delay range is explicit or inherited from the Workspace, and the resulting Job times are authorized exactly. Accepts `idempotency_key` for safe retries and `dry_run` to validate without enqueueing.
- `cancel_post`: cancels a scheduled post and its pending delivery Jobs.
- `publish_post_now`: queues an existing post for immediate publishing. Accepts `dry_run` to validate without queueing. This action is irreversible once a worker picks it up: repeat the call with `confirm=true` to proceed.
- `delete_post`: permanently deletes an editable post, its destination variants, and any linked draft. Repeat the call with `confirm=true` to proceed; a repeated call with the same `idempotency_key` replays the stored deletion.
- `retry_failed_variants`: queues a retry Job for each failed destination variant that can safely be sent again.
- `retry_variant`: queues a retry for one failed destination variant with a confirmed safe delivery outcome. Both retry operations use the post-action shape (`post_id` plus `expected_revision`) and return the post state with the durable retry Job ID.
- `get_media`: returns one workspace media asset with its usage and deletion eligibility.
- `update_media`: updates a workspace media asset's favorite flag or alt text.
- `delete_media`: moves a workspace media asset to Trash when `list_media` reports `can_delete`. Repeat the call with `confirm=true` to proceed.
- `list_post_events`: returns lifecycle events for a post with an opaque `cursor` input and `has_more`, `next_cursor`, and `total_count` outputs. Defaults to 100 events per response, up to 200.
- `list_variant_comments`: lists comments for a published variant with a `limit` input (1-100, default 50). Results beyond the limit are truncated in provider order and the response text notes the truncation.
- `get_post_metrics`: returns stored analytics per variant (normalized `views`, `reactions`, `engagements`, `impressions`, and `reach`) plus post totals. Read-only against stored snapshots; it triggers no provider calls.
- `get_dashboard_link`: builds an app-origin dashboard URL for a `post`, `media`, `account`, or `calendar` view so agents can hand users a link to the visualization. Pure URL builder besides the workspace access check.
- `search_docs`: searches the curated offline registry of documentation and assistant skill pages, returning titles, `/docs` paths, and snippets.
- `reply_to_comment`: replies to an opaque comment ID returned by `list_variant_comments`.
- `hide_comment`: hides a supported provider comment.
- `delete_comment`: permanently deletes a supported provider comment. Repeat the call with `confirm=true` to proceed.
- `suggest_next_slot`: returns the next free configured posting slot for a workspace.
- `upload_media_from_url` streams a public HTTP or HTTPS file of up to 50 MiB into media storage. Each server process allows eight simultaneous remote downloads, up to two per user. Imports can wait up to five seconds for a slot. Retry a busy tool call (`-32000`) after an earlier download finishes. Reuse the same `idempotency_key` to retrieve a completed upload without downloading it again.
- `upload_media_base64`: uploads local file bytes for clients without a file picker. Requires workspace editor access and `mcp:full`. Pass `workspace_id`, `filename`, and `content_base64`; optional fields are `mime_type` and `alt_text`. Standard base64 and `data:<mime-type>;base64,` URLs are accepted. Files are limited to 8 MiB decoded; the MCP JSON request limit is 12 MiB. Larger files use the local file picker or `upload_media_from_url`. Repeated bytes deduplicate within the workspace; this operation does not accept an idempotency key. Validation, quota, deduplication, processing, and usage accounting belong to the shared MediaHandler.

  Public URL verification runs during upload and explicit validation. Failed checks expire after one minute. `list_media` returns stored state without network checks, and failures retain their HTTP status and error until a new check replaces them.

- `render_local_media_upload`: opens the MCP Apps local file picker. The widget
  receives a one-use, ten-minute ticket bound to the workspace and authenticated
  actor. Before accepting the upload, OpenPost rechecks the session or token,
  app installation, scopes, workspace grant and current membership. Refusal
  leaves the ticket unused. Only one request can claim the ticket and stream
  the file through normal validation, quota, storage and deduplication.
  If the server is busy (429) or the upload times out (503), retry the same
  upload with the same ticket before it expires. Invalid files use up the ticket.
  Idempotent retries use a stored ticket ID to recover the same credential
  while the ticket is still valid. Instance backups omit tickets and their
  authority records. After an upgrade or restore, request a fresh ticket
  for any pending upload.

Operations whose schemas include `idempotency_key` route it into
the existing REST idempotency path (`mutationIdempotencyRequest` plus
`idempotency.Execute` and the idempotent application methods), so a retried
call replays the stored result instead of running the mutation again.
Irreversible tools (`delete_post`, `publish_post_now`, `delete_media`,
`delete_comment`) additionally require a machine-enforceable `confirm=true`
second call: the first call describes the irreversible effect and is rejected,
and only the confirmed repeat runs. Post mutations return a unified shape, a
summary status plus `job_id` (the first delivery Job; empty when no durable
work is enqueued). Every destination has its own Job, so `get_post` holds the
outcome of all of them. An optional `detail: summary|full` input selects the
complete post instead.
Comment mutations report `job_id`.

The directly advertised render tools are intentionally outside the delegated
operation catalog; clients call them only when they want their Apps UI.
Both render tools are read-only and stay visible to `mcp:read` connections:
`render_scheduler_widget` renders model-visible structured data, while
`render_local_media_upload` opens the picker and its one-use upload ticket
tool (`create_local_media_upload_ticket`) is app-only and requires `mcp:full`.

Keep the same filters while `has_more` is true. Pass `next_offset` as
`offset` for calendar pages and `next_cursor` as `cursor` for newest-first
posts, media, jobs and post events.

Posts and media default to 20 items per page and allow up to 100. Jobs
default to 50 and post events to 100, both capped at 200. Variant comments
default to 50 and truncate at 100 in provider order.

## Retired operation names and sunset policy

MCP uses post/variant names only. The earlier publication/rendition tool names
(`create_publication`, `set_publication_renditions`, `reply_to_rendition`, the
`adapt_platform_renditions` prompt, and the rest), the `publication_id`,
`rendition_id`, and `renditions` parameters, the `publication`/`publications`
result keys, and the unprefixed `search`/`query`/`execute` tool names are
removed and rejected. REST paths and bodies, OpenAPI, CLI nouns, database
columns, and internal identifiers keep the publication/rendition terms; only the
MCP assistant-facing surface uses post/variant names.

## Registry listing version and compatibility

The `version` in the repository's `config/mcp/server.json` belongs to the immutable **Official MCP Registry listing**. It is not the OpenPost application version and it is not the date-based MCP protocol version negotiated during `initialize`. The application reports its release through `/api/v1/version`; each MCP session reports and validates its negotiated protocol version separately.

OpenPost changes the registry version only when it publishes a new registry entry for the Hosted service `https://app.openpo.st/mcp` endpoint. Registry versions use stable semantic versioning:

- Major: an intentionally incompatible transport, authentication, tool-name, required-input, or result-contract change.
- Minor: a backward-compatible tool, prompt, resource, optional input, or result addition.
- Patch: metadata, description, example, or other behavior-preserving correction.

Every published registry version is immutable. During a coordinated endpoint migration, `config/mcp/server.json` and `docs/launch-kit/listings.md` may identify the same prepared version before publication. The listing must state that it is prepared, name the publication blocker, and preserve the currently published version. After publication, replace that preparation note with the live registry evidence. The repository check rejects ranges, prereleases, a changed Hosted service endpoint, or unexplained version drift.

The Hosted MCP endpoint is `https://app.openpo.st/mcp`. Clients configured with another origin must reconnect so the OAuth issuer and resource audience match the canonical endpoint.

The registry identity remains `io.github.rodrgds/openpost` after the source repository moved to `getopenpost/openpost`. Registry names identify immutable published records; the `repository.url` field points clients to the current organization-owned source.

This policy follows the [Official MCP Registry versioning guidance](https://modelcontextprotocol.io/registry/versioning), reviewed 2026-08-09. Clients should use MCP capability negotiation—not registry SemVer alone—to decide whether a specific operation is available.

## Current prompts

- `plan_social_post`: guides an assistant from a rough idea to a workspace-aware Post.
- `adapt_post_variants`: guides destination-specific copywriting for an existing Post.
- `review_schedule`: guides queue inspection and next-action recommendations without mutating Posts.

## Current scope

- Uses the same Bearer authentication path as the CLI and API tokens.
- Dedicated `mcp:read` and `mcp:full` tokens can be created in Settings for ChatGPT, Claude, and other MCP clients. Existing `cli:full` tokens also remain accepted by `/mcp` so `openpost-mcp` profiles continue to work.
- Publishes MCP protected-resource metadata and returns `WWW-Authenticate` plus `_meta["mcp/www_authenticate"]` challenges for unauthenticated MCP requests.
- Rejects untrusted browser origins, non-JSON requests, oversized request bodies, unsupported post-initialization protocol versions, and authenticated tokens with insufficient scope.
- Supports MCP `ping` and accepts `notifications/*` messages with HTTP `202 Accepted`, which keeps standard initialization handshakes quiet.
- Publishes OAuth authorization-server metadata for public PKCE clients, including `S256`, `mcp:read`, `mcp:full`, client ID metadata document support, dynamic client registration when the operator enables it (see external-applications.md; a registered client approved for `mcp:read` or `mcp:full` receives an installation-bound MCP token, and one approved for granular scopes receives a delegated REST token), and RFC 9207 issuer identification.
- Provides a browser approval page at `/oauth/authorize` and a form-encoded `/oauth/token` code exchange that mints the requested `mcp:read` or `mcp:full` API token; omitted scope defaults to `mcp:full`.
- Validates client metadata redirect URIs for URL-based client IDs, accepts ChatGPT fallback redirects for predefined clients, and binds OAuth-issued MCP tokens to the `/mcp` resource audience.
- Advertises and enforces `mcp:read` and `mcp:full` OAuth scopes, with optional single-workspace session boundaries for API-token and OAuth-issued MCP clients. Read tokens never receive `execute_operation` and the server rejects cached or direct mutation calls.
- Advertises a guaranteed read-only `query_operation` boundary separately from mutation-capable `execute_operation`, and enforces the catalog classification server-side before operation dispatch.
- Documents every advertised and discoverable parameter with examples, uses enums for fixed values, declares required fields and unknown-field behavior explicitly, and validates both operation input and structured output against the advertised schemas.
- Adds Apps SDK-friendly `_meta["openai/toolInvocation/invoking"]`, `_meta["openai/toolInvocation/invoked"]`, and `outputSchema` metadata to every tool descriptor.
- Exposes ChatGPT Apps-compatible scheduler and local-upload widget resources.
- Keeps data tools reusable across MCP clients and attaches widget UI metadata only to the two render tools. The local ticket tool is app-only.
- Provides `openpost-mcp` for local stdio clients without duplicating server tool logic.
- Advertises MCP prompt templates for common agentic scheduling workflows: planning a post, adapting platform renditions, and reviewing the publishing queue.
- Validates workspace membership and account ownership before returning, creating, scheduling, canceling, or uploading data.
- Keeps draft iteration agent-friendly: assistants can create, list, update, validate, schedule, cancel, and publish Posts through the canonical Post tools, set per-destination variants through `set_post_variants`, and inspect lifecycle events.
- Validates rendition targets against the Publication destination list so assistants do not create outputs that would never publish.
- Rejects media URL fetches that resolve to private, loopback, link-local, multicast, or otherwise local addresses.
- Enforces the same scheduled-publication and media-upload entitlement and usage accounting as the web/API paths.
- Records MCP tool calls in `mcp_tool_calls` with user, workspace, tool name, success/error status, error message, duration, and timestamp, and exposes recent calls in settings.
- Records API-token client ID, name, scope, and token prefix for MCP tool calls when a request uses a dedicated CLI/MCP token, so Settings can attribute activity to ChatGPT, Claude, CI, or another configured client.
- Returns structured content so assistants can inspect workspace, account, publication, destination, media, and suggested slot IDs without parsing prose.
- Returns provider catalog structured content so assistants can avoid trying to connect or schedule to planned providers before adapters exist.
- Lets assistants attach workspace-owned source media to Posts through `media`, while preserving destination-specific media overrides through `set_post_variants`.
- Accepted gaps (kept out deliberately; specced follow-ups, not oversights): no account connect/disconnect tools, no bulk operations, and no webhook management tools. Assistants connect accounts through the web settings flow and link users there with `get_dashboard_link` (`account` kind).
- OAuth has no per-client allow-listing: any standards-compliant OAuth client can start the flow with a valid client-metadata URL (matching redirect, `none` auth, code flow), and non-URL client IDs additionally work through the ChatGPT connector and loopback redirect fallbacks. The recorded client name is attribution for Settings activity only, never an access gate.

## Recommended toolsets per client

- Most clients (ChatGPT, Claude, Codex, Cursor, IDE assistants): use the default `/mcp` endpoint. It advertises everyday core tools directly plus `search_operations`, `query_operation`, `execute_operation`, and the Apps widgets, staying under 12,000 tokens.
- Group-focused or full-catalog workflows: pass `?tools=video,publishing` to add groups to the core set, or `?tools=all` to list every canonical operation directly. Use `openpost-mcp --tools ...` with the local stdio bridge.
- Strictly token-constrained or search-first clients: use `/mcp/code`. Start each task with `search_operations`, run reads through `query_operation`, mutations through `execute_operation`, and render through `render_scheduler_widget` only when a visual summary helps.
- Self-hosted operators choose with `OPENPOST_MCP_MODE`: `direct` (default, everyday core + search), `search` (compact routing only), or `both` (all canonical operations + routing). Changing the list never changes permissions; `mcp:read` connections always lose `execute_operation` and the ticket tool regardless of mode.
- From `apps/server`, run `go run ./cmd/openpost-mcp-tools -json` for the listing or use `-stats` for per-tool token estimates. For example, add `-mode direct -tools video,publishing -scope mcp:read` to inspect those groups with read-only access.
