# @getopenpost/sdk: rules for coding agents

TypeScript client for the OpenPost API. Node 20+, Bun, or Cloudflare Workers. No runtime dependencies.

## Install and auth

```sh
npm install @getopenpost/sdk
```

```ts
import { OpenPost } from "@getopenpost/sdk";

const openpost = new OpenPost({
  token: process.env.OPENPOST_TOKEN,
  workspaceId: process.env.OPENPOST_WORKSPACE_ID,
});
```

- Environment fallbacks: `OPENPOST_TOKEN`, `OPENPOST_WORKSPACE_ID` (then `OPENPOST_WORKSPACE`), `OPENPOST_URL` (then `OPENPOST_INSTANCE`).
- Default origin is `https://app.openpo.st`. For self-hosting set `baseUrl` to the origin, without `/api/v1`.
- Never hardcode or log the token. The SDK refuses HTTP origins unless `allowInsecureHttp: true`.
- `openpost.workspaceId()` returns the default workspace or throws `missing_config`.
- Find IDs with `openpost.workspaces.list()` and `openpost.accounts.list(workspaceId)`.

## Publish flow

Create, validate, publish or schedule, then wait. Creating never publishes.

```ts
const draft = await openpost.posts.create({
  workspace_id: openpost.workspaceId(),
  title: "Launch day",
  content_profile: "short_text",
  source_text: "We just shipped the new import flow.",
  social_account_ids: ["acc_linkedin"],
});
await openpost.posts.validate(draft.id, { throwOnInvalid: true });
const action = await openpost.posts.publishNow(draft.id, draft.revision);
if (action.job_id) await openpost.jobs.wait(action.job_id);
const post = await openpost.posts.wait(draft.id);
```

- To publish later, set `scheduled_at` on `create` or `update`, then call `posts.schedule(id, revision)`. A scheduled job stays pending until its time, so do not `jobs.wait` for it in a short-lived process.
- Media: `openpost.media.upload({ workspaceId, file, filename, mimeType, altText })`, then pass `media: [{ media_id: asset.id }]` to `create`.
- Per-account changes: `posts.upsertVariants(id, revision, variants)` replaces the whole destination set, so send every variant to keep. Read `accounts.destinationOptions(accountId)` before writing provider `settings`.
- `posts.retryFailed(id)` retries only failed variants. Never call `publishNow` again to retry.

## Revisions, retries, errors

- `publishNow`, `schedule`, `cancel`, and `remove` take the `revision` you last read. A stale value throws `conflict`: re-read the post, reconcile, then retry.
- The SDK retries one failed `GET` (429 or 5xx). It never retries a write. If a write response is lost, read the post first and write again only if the change is missing.
- `jobs.wait` throws `operation_failed` if the job fails, and `timeout` if it runs too long. It never reruns the action.
- A finished job does not mean every network published. Use `summarizePost(post)`: status is `complete`, `partial`, or `pending`. An outcome of `unknown` needs a read of the post or the network before any retry.
- Catch `OpenPostError` and switch on `error.code` and `error.disposition` (`never`, `after-delay`, `after-reconnect`, `reconcile-first`). Wait `retryAfterMs` on `rate_limited`. `reconcile-first` means the request may have run.
- Inbox actions: reuse the same `client_operation_id` when resending an interrupted action, or a reply can post twice.
- Tracked links: `links.create(workspaceId, requestId, links)` returns the first result when you repeat the same `requestId` and links. Creating a link never changes a post, so put `short_url` in the text yourself. `links.update` replaces every editable field.
- Store the post ID and `job_id` in your job output so a rerun checks instead of creating again.

## Read more

- Exported types, errors, and helpers carry JSDoc in `dist/*.d.ts`.
- Index for agents: https://openpo.st/docs/llms.txt
- Markdown pages (append `.md`):
  - https://openpo.st/docs/automate/sdk/index.md
  - https://openpo.st/docs/automate/sdk/posts.md
  - https://openpo.st/docs/automate/sdk/resources.md (every method and type)
  - https://openpo.st/docs/automate/sdk/reliability.md
