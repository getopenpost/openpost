import { expect, test } from "bun:test";
import createClient from "openapi-fetch";
import type { paths } from "@openpost/api-contract";
import { normalizeAnalyticsFilters } from "@openpost/query-catalog";

import { mockSecureStore } from "../../tests/fixtures/secure-store";

mockSecureStore();

const { createMobileQueryAPI } = await import("./query-api");

function queryFixture(body: unknown, status = 200) {
  const requests: Request[] = [];
  const transport = createClient<paths>({
    baseUrl: "https://review.invalid/api/v1",
    fetch: async (request) => {
      requests.push(request);
      return Response.json(body, { status });
    },
  });
  return { api: createMobileQueryAPI(() => transport), requests };
}

test("sends workspace, account, range and pagination to the analytics API", async () => {
  const result = { range_days: 7, content_next_cursor: "next-page" };
  const { api, requests } = queryFixture(result);
  const controller = new AbortController();
  const overview = await api.getAnalyticsOverview(
    "workspace-a",
    { days: 7, accountId: "account-b", accountIds: ["account-b"], sort: "views", limit: 10 },
    "page-c",
    controller.signal,
  );

  expect(overview).toMatchObject(result);
  expect(requests).toHaveLength(1);
  const url = new URL(requests[0].url);
  expect(url.pathname).toBe("/api/v1/analytics");
  expect(Object.fromEntries(url.searchParams)).toEqual({
    workspace_id: "workspace-a",
    days: "7",
    account_id: "account-b",
    account_ids: "account-b",
    sort: "views",
    cursor: "page-c",
    limit: "10",
  });
  controller.abort();
  expect(requests[0].signal.aborted).toBe(true);
});

test("omits unselected analytics filters and surfaces server failures", async () => {
  const { api, requests } = queryFixture({ detail: "Analytics unavailable" }, 503);
  await expect(
    api.getAnalyticsOverview(
      "workspace-a",
      { days: 30, accountId: "", accountIds: [], sort: "engagement", limit: 50 },
      "",
      new AbortController().signal,
    ),
  ).rejects.toMatchObject({ status: 503 });
  const url = new URL(requests[0].url);
  expect(url.searchParams.has("account_id")).toBe(false);
  expect(url.searchParams.has("account_ids")).toBe(false);
  expect(url.searchParams.has("cursor")).toBe(false);
});

test("sends the normalized multi-account selection with pagination", async () => {
  const { api, requests } = queryFixture({ content: [], content_total: 0 });
  await api.getAnalyticsOverview(
    "workspace-a",
    normalizeAnalyticsFilters({ days: 30, accountIds: [" account-c ", "account-b", "account-c"] }),
    "selection-page",
    new AbortController().signal,
  );
  const url = new URL(requests[0].url);
  expect(url.searchParams.get("account_ids")).toBe("account-b,account-c");
  expect(url.searchParams.has("account_id")).toBe(false);
  expect(url.searchParams.get("cursor")).toBe("selection-page");
  expect(url.searchParams.get("workspace_id")).toBe("workspace-a");
});

test("keeps older cloud projects searchable across summary pages", async () => {
  const requests: URL[] = [];
  const transport = createClient<paths>({
    baseUrl: "https://review.invalid/api/v1",
    fetch: async (request) => {
      const url = new URL(request.url);
      requests.push(url);
      return url.searchParams.has("cursor")
        ? Response.json([{ id: "older" }])
        : Response.json([{ id: "latest" }], { headers: { "X-Next-Cursor": "more+/=" } });
    },
  });
  const api = createMobileQueryAPI(() => transport);
  const projects = await api.listVideoProjectSummaries(
    "studio",
    false,
    new AbortController().signal,
  );
  expect(projects.map((project) => project.id)).toEqual(["latest", "older"]);
  expect(requests.map((url) => url.pathname)).toEqual([
    "/api/v1/video-project-summaries",
    "/api/v1/video-project-summaries",
  ]);
  expect(Object.fromEntries(requests[1].searchParams)).toEqual({
    workspace_id: "studio",
    include_trash: "false",
    cursor: "more+/=",
  });
});

test.each([200, 404, 403, 503])(
  "browses project summaries with compatible server status %i",
  async (status) => {
    const requests: Request[] = [];
    let selectTransport = 0;
    const controller = new AbortController();
    const metadata = {
      id: "project",
      workspace_id: "workspace-a",
      name: "Launch",
      head_revision: 1,
      sync_status: "synced" as const,
      created_by_user_id: "user",
      updated_by_user_id: "user",
      created_at: "2026-10-13T20:00:00Z",
      updated_at: "2026-10-13T20:00:00Z",
    };
    const transport = createClient<paths>({
      baseUrl: "https://review.invalid/api/v1",
      fetch: async (request) => {
        requests.push(request);
        if (new URL(request.url).pathname.endsWith("/video-projects"))
          return Response.json([
            { ...metadata, document: { schemaFamily: "quick-cut", timeline: { items: [] } } },
          ]);
        return status === 200
          ? Response.json([{ ...metadata, schema_family: "quick-cut" }])
          : Response.json({ detail: "Summary request failed" }, { status });
      },
    });
    const api = createMobileQueryAPI(() => {
      selectTransport++;
      return transport;
    });
    const result = api.listVideoProjectSummaries("workspace-a", true, controller.signal);
    if (status === 200 || status === 404) {
      await expect(result).resolves.toEqual([{ ...metadata, schema_family: "quick-cut" }]);
    } else {
      await expect(result).rejects.toMatchObject({ status });
    }
    expect(requests.map((request) => new URL(request.url).pathname)).toEqual(
      status === 404
        ? ["/api/v1/video-project-summaries", "/api/v1/video-projects"]
        : ["/api/v1/video-project-summaries"],
    );
    expect(selectTransport).toBe(1);
    for (const request of requests)
      expect(Object.fromEntries(new URL(request.url).searchParams)).toEqual({
        workspace_id: "workspace-a",
        include_trash: "true",
      });
    controller.abort();
    expect(requests.every((request) => request.signal.aborted)).toBe(true);
  },
);

test("loads the submitted review snapshots through the publication review route", async () => {
  const { api, requests } = queryFixture([
    {
      id: "review-a",
      publication_id: "post-a",
      workspace_id: "workspace-a",
      snapshot: { title: "Submitted version" },
    },
  ]);
  const controller = new AbortController();
  const rows = await api.listPublicationReviews("workspace-a", "post-a", controller.signal);
  expect(new URL(requests[0].url).pathname).toBe("/api/v1/publications/post-a/reviews");
  expect(rows[0]?.snapshot.title).toBe("Submitted version");
  controller.abort();
  expect(requests[0].signal.aborted).toBe(true);
});

test("reads links and post clicks from the Workspace and omits unused filters", async () => {
  const { api, requests } = queryFixture({ links: [], placements: [] });
  const { signal } = new AbortController();
  await api.getLinkLibrary("workspace-a", { q: "launch", limit: 50, offset: 0 }, signal);
  await api.getLinkReport("workspace-a", { publication_id: "post-b", days: 365 }, signal);
  const [library, report] = requests.map(({ url }) => new URL(url));
  expect(library.pathname).toBe("/api/v1/workspaces/workspace-a/links");
  expect(Object.fromEntries(library.searchParams)).toEqual({
    q: "launch",
    limit: "50",
    offset: "0",
  });
  expect(report.pathname).toBe("/api/v1/workspaces/workspace-a/links/report");
  expect(Object.fromEntries(report.searchParams)).toEqual({
    publication_id: "post-b",
    days: "365",
  });
});
