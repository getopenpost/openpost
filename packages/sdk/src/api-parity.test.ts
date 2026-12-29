import { expect, it } from "vitest";
import { OpenPost } from "./index";

function fixture(...responses: Response[]) {
  const requests: Request[] = [];
  const fetch: typeof globalThis.fetch = async (url, init) => {
    requests.push(new Request(url, init));
    return responses.shift() ?? Response.json([]);
  };
  const sdk = new OpenPost({
    baseUrl: "https://example.test",
    token: "tok",
    workspaceId: "w",
    fetch,
  });
  const query = (index: number) => Object.fromEntries(new URL(requests[index]!.url).searchParams);
  return { sdk, requests, query };
}

it("keeps list arrays and follows post, job and event cursors without interpreting them", async () => {
  const page = () =>
    Response.json([{ id: "one" }], {
      headers: {
        "X-Total-Count": "3",
        "X-Limit": "1",
        "X-Offset": "0",
        "X-Next-Offset": "1",
        "X-Has-More": "true",
        "X-Next-Cursor": "a+b/=",
      },
    });
  const { sdk, query } = fixture(page(), Response.json(null), page(), Response.json([]), page());
  const posts = await sdk.posts.listPage({
    search: "New & old",
    created_from: "2026-01-01T00:00:00Z",
    limit: 1,
  });
  expect(posts).toMatchObject({
    items: [{ id: "one" }],
    total: 3,
    limit: 1,
    offset: 0,
    has_more: true,
    next_cursor: "a+b/=",
  });
  expect(query(0)).toEqual({
    workspace_id: "w",
    search: "New & old",
    created_from: "2026-01-01T00:00:00Z",
    limit: "1",
  });
  expect(await sdk.posts.list({ cursor: posts.next_cursor! })).toEqual([]);
  expect(query(1).cursor).toBe("a+b/=");
  const jobs = await sdk.jobs.listPage({
    category: "publishing",
    run_before: "2026-01-01T00:00:00Z",
  });
  expect(query(2)).toEqual({
    category: "publishing",
    run_before: "2026-01-01T00:00:00Z",
  });
  expect(await sdk.jobs.list({ cursor: jobs.next_cursor! })).toEqual([]);
  expect(query(3)).toEqual({ cursor: "a+b/=" });
  expect((await sdk.posts.eventsPage("post", { cursor: "old" })).next_cursor).toBe("a+b/=");
  expect(query(4)).toEqual({ cursor: "old" });
});

it("resumes calendar pages at the server offset and stops at the last page", async () => {
  const { sdk, query } = fixture(
    Response.json([{ id: "one" }], {
      headers: { "X-Has-More": "true", "X-Next-Offset": "11" },
    }),
    Response.json([], {
      headers: { "X-Has-More": "false", "X-Next-Offset": "11" },
    }),
  );
  const first = await sdk.posts.listPage({ calendar_order: true, offset: 10 });
  expect(first.next_cursor).toBeUndefined();
  const last = await sdk.posts.listPage({
    calendar_order: true,
    offset: first.next_offset!,
  });
  expect(query(1)).toMatchObject({ calendar_order: "true", offset: "11" });
  expect(last.has_more).toBe(false);
  expect(last.next_offset).toBeUndefined();
});

it("passes library and Inbox filters, including false and zero, and keeps numeric media limits", async () => {
  const { sdk, query } = fixture(
    Response.json({ media: null, total: 0 }),
    Response.json({ media: [], total: 0 }),
    Response.json({
      items: [],
      total: 3,
      next_cursor: "older",
      triage_enabled: true,
    }),
  );
  expect(
    await sdk.media.list("w", {
      search: "cover",
      tag_ids: "a,b",
      untagged: false,
      min_width: 0,
      offset: 5,
      limit: 200,
    }),
  ).toEqual({ media: [], total: 0 });
  expect(query(0)).toEqual({
    workspace_id: "w",
    search: "cover",
    tag_ids: "a,b",
    untagged: "false",
    min_width: "0",
    offset: "5",
    limit: "200",
  });
  await sdk.media.list("w", 17);
  expect(query(1)).toEqual({ workspace_id: "w", limit: "17" });
  const page = await sdk.inbox.list({
    workspace_id: "w",
    search: "launch",
    triage_filter: "leads",
    offset: 5,
    limit: 100,
  });
  expect(page.triage_enabled).toBe(true);
  await sdk.inbox.list({ workspace_id: "w", cursor: page.next_cursor! });
  expect(query(2)).toMatchObject({
    search: "launch",
    triage_filter: "leads",
    offset: "5",
    limit: "100",
  });
  expect(query(3).cursor).toBe("older");
});

it("rejects ambiguous paging and out-of-range limits before sending", async () => {
  const { sdk, requests } = fixture();
  for (const result of [
    sdk.posts.list({ calendar_order: true, cursor: "older" }),
    sdk.jobs.list({ offset: 1, cursor: "older" }),
    sdk.media.list("w", 201),
    sdk.inbox.list({ workspace_id: "w", limit: 101 }),
  ]) {
    await expect(result).rejects.toMatchObject({ code: "validation" });
  }
  expect(requests).toHaveLength(0);
});

it("returns usable validation issues and retains structured details on failure", async () => {
  const issue = {
    code: "too_long",
    severity: "error",
    provider: "instagram",
    message: "too_long",
    fallback_message: "Shorten the caption",
    scope: "segment",
    scope_id: "s1",
    segment_id: "s1",
    parameters: { max: 20 },
  };
  const invalid = {
    valid: false,
    issues: [{ severity: "warning", message: "Add alt text", code: "alt_text" }, issue],
  };
  const { sdk } = fixture(Response.json({ valid: true, issues: null }), Response.json(invalid));
  expect((await sdk.posts.validate("post")).issues).toEqual([]);
  await expect(sdk.posts.validate("post", { throwOnInvalid: true })).rejects.toMatchObject({
    code: "validation",
    message: "instagram: Shorten the caption",
    details: invalid,
  });
});

it("discovers collaborators from an account's resolved setting and preserves option paging", async () => {
  const setting = { key: "collaborators", options_source: "instagram_professional_accounts" };
  const { sdk, requests, query } = fixture(
    Response.json({
      profiles: [{ key: "image_post" }],
      capabilities: [{ media: { max_count: 10 } }],
    }),
    Response.json({ accounts: [{ account_id: "a b", settings: [setting] }] }),
    Response.json({ options: [{ label: "@studio", value: "studio" }], next_cursor: "next" }),
  );
  const matrix = await sdk.capabilities.list();
  expect(matrix.capabilities[0]?.media.max_count).toBe(10);
  expect(matrix.profiles[0]?.key).toBe("image_post");
  const input = {
    account_ids: ["a b"],
    segments: [{ id: "s", content: "Hello" }],
  };
  const { accounts } = await sdk.capabilities.resolve(input);
  const source = accounts[0]!.settings!.find((s) => s.key === "collaborators")!.options_source!;
  const page = await sdk.accounts.publishingOptions("a b", source, {
    search: "@studio",
    limit: 1,
    cursor: "start",
  });
  expect(page.options[0]?.value).toBe("studio");
  expect(page.next_cursor).toBe("next");
  expect(requests.map((r) => new URL(r.url).pathname)).toEqual([
    "/api/v1/capabilities",
    "/api/v1/capabilities/resolve",
    "/api/v1/accounts/a%20b/publishing-options/instagram_professional_accounts",
  ]);
  expect(requests[0]!.headers.has("Authorization")).toBe(false);
  expect(requests[1]!.headers.get("Authorization")).toBe("Bearer tok");
  expect(await requests[1]!.json()).toEqual(input);
  expect(query(2)).toEqual({ search: "@studio", limit: "1", cursor: "start" });
});

it("sends optional creation replay keys only in the header", async () => {
  const { sdk, requests } = fixture();
  const input = {
    workspace_id: "w",
    name: "Team",
    accounts: [{ social_account_id: "a" }],
  };
  await sdk.workspaces.create("Studio");
  await sdk.workspaces.create("Studio", { idempotencyKey: "ws-key" });
  await sdk.socialSets.create(input, { idempotencyKey: "set-key" });
  expect(requests.map((r) => r.headers.get("Idempotency-Key"))).toEqual([
    null,
    "ws-key",
    "set-key",
  ]);
  expect(await requests[1]!.json()).toEqual({ name: "Studio" });
  expect(await requests[2]!.json()).toEqual(input);
  expect(new URL(requests[2]!.url).pathname).toBe("/api/v1/social-sets");
});

it("rejects unusable pages before returning misleading continuations", async () => {
  const { sdk } = fixture(
    Response.json({ items: [] }),
    Response.json([], { headers: { "X-Has-More": "true", "X-Next-Offset": "5" } }),
    Response.json([], { headers: { "X-Has-More": "true", "X-Next-Cursor": "stuck" } }),
  );
  await expect(sdk.jobs.listPage()).rejects.toMatchObject({ code: "validation" });
  await expect(sdk.posts.listPage({ calendar_order: true, offset: 5 })).rejects.toMatchObject({
    code: "validation",
  });
  await expect(sdk.jobs.listPage({ cursor: "stuck" })).rejects.toMatchObject({
    code: "validation",
  });
});

it("validates link paging before sending requests", async () => {
  const { sdk, requests } = fixture();
  await expect(sdk.links.list("ws", { offset: -1 })).rejects.toMatchObject({ code: "validation" });
  await expect(sdk.links.list("ws", { limit: 201 })).rejects.toMatchObject({ code: "validation" });
  expect(requests).toEqual([]);
});

it("never silently loses a malformed event continuation", async () => {
  const { sdk } = fixture(Response.json([], { headers: { "X-Has-More": "true" } }));
  await expect(sdk.posts.eventsPage("post")).rejects.toMatchObject({ code: "validation" });
});
