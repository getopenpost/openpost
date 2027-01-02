# @getopenpost/sdk

Official TypeScript SDK for the [OpenPost](https://openpo.st) API. Create posts, manage per-account variants, upload media, and track publishing jobs from Node 20+, Bun, or Cloudflare Workers. Zero runtime dependencies: only `fetch` is used.

```ts
import { OpenPost } from "@getopenpost/sdk";

const openpost = new OpenPost({
  baseUrl: "https://app.openpo.st",
  token: process.env.OPENPOST_TOKEN,
  workspaceId: process.env.OPENPOST_WORKSPACE_ID,
});

const draft = await openpost.posts.create({
  workspace_id: openpost.workspaceId(),
  title: "Launch day",
  content_profile: "short_text",
  source_text: "We just shipped our TypeScript SDK.",
  social_account_ids: ["acc_..."],
});

await openpost.posts.validate(draft.id, { throwOnInvalid: true });
await openpost.posts.publishNow(draft.id, draft.revision);
const done = await openpost.posts.wait(draft.id);
console.log(done.status); // published
```

## Install

```bash
npm install @getopenpost/sdk
```

Mint a workspace API token in OpenPost (API tokens settings) and pass it as `token`, or set `OPENPOST_TOKEN`. Override the instance with `baseUrl` or `OPENPOST_URL`. The default workspace comes from `workspaceId`, `OPENPOST_WORKSPACE_ID`, or `OPENPOST_WORKSPACE` (shared with the Go CLI).

## Posts

Posts are the authored record; variants are the per-account variants. Copy Social Set defaults into variants on create, let explicit post values win, and never rewrite existing posts when a set changes. Request fields such as `renditions` and `publication_id` mirror the HTTP API and keep their names.

```ts
// Destination-specific text plus provider settings for one account.
const options = await openpost.accounts.destinationOptions("acc_...");
console.dir(options, { depth: null });

await openpost.posts.upsertVariants(draft.id, draft.revision, [
  {
    social_account_id: "acc_...",
    body: "We just shipped our TypeScript SDK. Try it:",
    settings: { url: "https://openpo.st" },
  },
]);

// Lifecycle actions all take the revision you last saw, so stale
// automation fails with a conflict instead of clobbering edits.
await openpost.posts.publishNow(draft.id, draft.revision);
await openpost.posts.cancel(draft.id, draft.revision);
await openpost.posts.retryFailed(draft.id);
const events = await openpost.posts.events(draft.id);
```

## List posts, jobs, media and Inbox items

`posts.list()` and `jobs.list()` return arrays. Use `listPage()` for continuation, and keep the same filters on each request. Pass `next_cursor` as `cursor` for newest-first results. Calendar queries use `next_offset` as `offset`.

```ts
const query = {
  workspace_id: openpost.workspaceId(),
  search: "launch",
  limit: 50,
};
let page = await openpost.posts.listPage(query);
for (;;) {
  for (const post of page.items) console.log(post.id, post.title);
  if (!page.next_cursor) break;
  page = await openpost.posts.listPage({ ...query, cursor: page.next_cursor });
}
```

Use `created_from` and `created_before` for creation times, or `calendar_from` and `calendar_before` together for calendar dates. Both ranges use RFC 3339 timestamps and exclude the upper bound. Set `calendar_order: true` to list all dated posts earliest first. For jobs, `run_from` and `run_before` filter scheduled runs. Use `category: "publishing"` for delivery jobs. Job cursor pages report a total of zero, so keep the first page's count.

Posts, post events, jobs and media accept limits from 1 to 200. Use `posts.eventsPage(id, { cursor })` for older events. For Inbox items, use `inbox.list({ workspace_id, search, triage_filter: "needs_reply" })` and follow `next_cursor`. Inbox and publishing options accept limits from 1 to 100.

## Media

`media.list(workspaceId, { search: "cover", type: "image", offset: 0, limit: 50 })` returns `media` and `total`. Increase the offset by the number of items received until it reaches the total or the page is empty. A numeric second argument still sets the limit.

`upload()` hides the three-step session flow: reserve the row, PUT the bytes to the storage target, then complete. Bytes go to external storage targets without the API token.

```ts
const asset = await openpost.media.upload({
  workspaceId: "ws_...",
  file: new Uint8Array(await Bun.file("cover.png").arrayBuffer()),
  filename: "cover.png",
  mimeType: "image/png",
  altText: "Launch cover art",
});
```

## Tracked links

Destinations are kept exactly as given, and no post changes when you create a link. Repeat the same request ID and links to retry safely.

```ts
const [link] = await openpost.links.create("ws_...", "launch-2027", [
  { destination: "https://openpo.st/?utm_campaign=launch", title: "Launch" },
]);
const qrDataUrl = await openpost.links.qr("ws_...", link.id, "svg");
const report = await openpost.links.report("ws_...", { link_id: link.id, days: 7 });
```

## Publishing rules and collaborator lookup

`openpost.capabilities.list()` returns all profiles and the publishing rules for each provider and format. Resolve the draft to check a connected account's settings and readiness. For Instagram collaborator lookup, use the source the account returns and search for one exact professional username.

```ts
const accountId = "acc_...";
const { accounts: resolved } = await openpost.capabilities.resolve({
  account_ids: [accountId],
  requested_output_profiles: { [accountId]: "instagram.feed" },
  segments: [{ id: "cover", media: [{ media_id: asset.id }] }],
});
const field = resolved[0]?.settings?.find((setting) => setting.key === "collaborators");
if (field?.options_source) {
  const page = await openpost.accounts.publishingOptions(accountId, field.options_source, {
    search: "@studio",
  });
  console.log(page.options);
}
```

When the field has no `options_source`, skip lookup. You can still enter the username manually when the field is available. Check `posts.validate(id)` before publishing. Issues include the affected scope, segment, media and field when available. With `throwOnInvalid: true`, the error's `details` retains all issues, including warnings.

## Accounts, Social Sets, jobs

```ts
const accounts = await openpost.accounts.list("ws_...");
const options = await openpost.accounts.destinationOptions("acc_...");
const sets = await openpost.socialSets.list("ws_...");
const failedJobs = await openpost.jobs.list({
  workspace_id: "ws_...",
  status: "failed",
});
```

To retry creation after a lost response, pass `{ idempotencyKey }` as the second argument to `workspaces.create(name)` or `socialSets.create({ workspace_id, name, accounts })` on a server that supports replay. Store a unique key before the first request. Reuse it with the same input within 24 hours. The SDK never retries writes automatically.

Post responses expose `creation_source`. Records created through this package use `sdk`.

## Errors

```ts
import { OpenPost, OpenPostError } from "@getopenpost/sdk";

try {
  await openpost.posts.schedule(id, revision);
} catch (error) {
  if (error instanceof OpenPostError && error.code === "conflict") {
    // Someone edited the post; re-read it and retry.
  }
}
```

Every error carries a `disposition` automation can switch on (`never` |
`after-delay` | `after-reconnect` | `reconcile-first`). `reconcile-first`
means the request may have executed: re-read state before retrying, never
blind-retry. For HTTP failures, `problemCode` preserves the API’s specific
code, such as `validation_failed`. The SDK’s broader category stays in
`code`. Use `details` for field errors. `toJSON()` includes both codes,
the status, disposition and details.

| Code               | HTTP      | Disposition       | Retry?                               |
| ------------------ | --------- | ----------------- | ------------------------------------ |
| `missing_config`   | —         | `never`           | no, set token/workspace              |
| `unauthorized`     | 401       | `after-reconnect` | no, reconnect first                  |
| `forbidden`        | 402 / 403 | `never`           | no, check access or the plan         |
| `not_found`        | 404       | `never`           | no                                   |
| `conflict`         | 409       | `never`           | no, re-read first                    |
| `validation`       | 400 / 422 | `never`           | no, fix the input                    |
| `rate_limited`     | 429       | `after-delay`     | yes (`retryAfterMs`)                 |
| `server`           | 5xx / 424 | `after-delay`     | GET retries a 5xx once; writes never |
| `operation_failed` | 424 / 501 | `never`           | no, read `problemCode`               |
| `ambiguous`        | —         | `reconcile-first` | no, reconcile first                  |
| `timeout`          | —         | `after-delay`     | caller decides                       |
| `network`          | —         | `after-delay`     | caller decides                       |

## Outcomes

Variants are the per-destination truth. `describeVariant` maps one
variant to an exhaustive outcome: `published` requires the provider
native id, a `published` row without one (or a `failed` row with no error
detail) reports `unknown` with a `reconcile-first` disposition.
`summarizePost` derives one aggregate (`pending` | `complete` |
`partial`); partial success is first-class, so mixed results never read
as `published`. A post where every variant failed also reports
`partial`: the counts (`published`, `failed`, `pending`, `unknown`)
distinguish it from mixed results.

```ts
import { describeVariant, summarizePost } from "@getopenpost/sdk";

const summary = summarizePost(post);
if (summary.status === "partial") {
  for (const outcome of summary.outcomes) {
    console.log(outcome.state, outcome.disposition);
  }
}
```

## Testing

`@getopenpost/sdk/testing` ships a deterministic mock of the automation
surface: no network, fixed ids and timestamps, and one scenario string
plus an `advance()` latch for async pipelines. The subpath is separate
from the root import so production bundles never carry it.

```ts
import { MockOpenPost } from "@getopenpost/sdk/testing";

const mock = new MockOpenPost("processing-then-success");
const draft = await mock.posts.create({
  workspace_id: "ws_...",
  title: "Launch",
  content_profile: "short_text",
  source_text: "We shipped.",
  social_account_ids: ["acc_..."],
});
await mock.posts.publishNow(draft.id, draft.revision);
mock.advance(); // complete pending provider work without timers
const done = await mock.posts.wait(draft.id);
```

Scenarios: `immediate-success`, `processing-then-success`,
`mixed-success-failure`, `rate-limited`, `reconnect-required`,
`ambiguous-accept`. `history()` records every operation with a sequence
number; `reset()` clears state and counters.

## Automation surface

| Surface            | Use when                                                |
| ------------------ | ------------------------------------------------------- |
| **SDK** (this pkg) | CI jobs, scripts, and agents calling OpenPost over HTTP |
| **CLI**            | Terminal publishing and login via `openpost`            |
| **MCP**            | Agentic tools inside a running OpenPost instance        |
| **n8n**            | Visual workflows with `@getopenpost/n8n-nodes-openpost` |

## License

MIT. See [LICENSE](./LICENSE).
