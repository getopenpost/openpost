import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { openPostQueryKeys, type Publication, type QueryPageResult } from "@openpost/query-catalog";
import { isCancelledError, QueryObserver } from "@tanstack/react-query";

import { mockSecureStore } from "../../tests/fixtures/secure-store";

mockSecureStore();

const { setServer } = await import("./server");
const { captureApiRequestIdentity, commitTokenForIdentity, commitWorkspaceIdForIdentity } =
  await import("./api/client");
const { publicationActivityOptions, publicationOptions } = await import("./queries");
const { queryClient: client } = await import("./query-client");

const workspaceId = "workspace-1";
const publicationId = "publication-1";
const detailKey = openPostQueryKeys.publications.detail(workspaceId, publicationId);
const originalFetch = globalThis.fetch;

describe("publication detail cache ordering", () => {
  beforeEach(async () => {
    await setServer("https://publication-cache.example.com");
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    client.clear();
  });

  test("replaces initial-only detail from a list and clears it when switching Workspaces", async () => {
    const scheduled = publication("scheduled");
    client.setQueryData<QueryPageResult<Publication>>(
      publicationActivityOptions(workspaceId, "scheduled").queryKey,
      { items: [scheduled], total: 1, nextCursor: "" },
      { updatedAt: 100 },
    );
    const published = publication("published");
    const list = deferResponse([published]);
    const request = client.fetchQuery(publicationActivityOptions(workspaceId, "published"));
    await list.started;
    const observer = new QueryObserver(
      client,
      publicationOptions(client, workspaceId, publicationId),
    );
    expect(observer.getCurrentResult().data).toEqual(scheduled);
    expect(client.getQueryState(detailKey)?.dataUpdateCount).toBe(0);

    list.respond();
    await request;
    expect(client.getQueryData<Publication>(detailKey)).toEqual(published);
    observer.setOptions({
      ...publicationOptions(client, "workspace-2", publicationId),
      enabled: false,
    });
    expect(observer.getCurrentResult().data).toBeUndefined();
    observer.destroy();
  });

  for (const newerDetail of [false, true]) {
    test(
      newerDetail
        ? "lets a genuinely newer detail response replace a concurrent list seed"
        : "does not let a slow detail response overwrite a newer list seed",
      async () => {
        const scheduled = publication("scheduled");
        if (newerDetail) client.setQueryData(detailKey, scheduled);
        const detail = newerDetail
          ? publication("published", 6, "2026-09-01T12:01:00Z")
          : scheduled;
        const pending = deferResponse(detail);
        const request = client.fetchQuery({
          ...publicationOptions(client, workspaceId, publicationId),
          staleTime: 0,
        });
        await pending.started;

        const status = newerDetail ? "failed" : "published";
        const listed = publication(status);
        globalThis.fetch = (async () => Response.json([listed])) as unknown as typeof fetch;
        await client.fetchQuery(publicationActivityOptions(workspaceId, status));
        pending.respond();

        const expected = newerDetail ? detail : listed;
        expect(await request).toEqual(expected);
        expect(client.getQueryData<Publication>(detailKey)).toEqual(expected);
      },
    );
  }

  for (const change of ["Workspace", "actor"]) {
    const name =
      change === "Workspace"
        ? "keeps the original Workspace's list when switching Workspaces"
        : "cancels the previous actor's list when the token changes";
    test(name, async () => {
      await commitTokenForIdentity("original-token", captureApiRequestIdentity());
      await commitWorkspaceIdForIdentity(workspaceId, captureApiRequestIdentity());
      const draft = publication("draft");
      const list = deferResponse([draft]);
      const request = client.fetchQuery(publicationActivityOptions(workspaceId, "draft"));
      await list.started;
      const identity = captureApiRequestIdentity();
      if (change === "Workspace") {
        expect(await commitWorkspaceIdForIdentity("workspace-2", identity)).toBe(true);
        list.respond();
        await request;
        expect(client.getQueryData<Publication>(detailKey)).toEqual(draft);
      } else {
        const outcome = request.catch((error: unknown) => error);
        expect(await commitTokenForIdentity("replacement-token", identity)).toBe(true);
        list.respond();
        expect(isCancelledError(await outcome)).toBe(true);
        expect(client.getQueryData(detailKey)).toBeUndefined();
      }
    });
  }

  test("rejects a publication before it can poison another Workspace partition", async () => {
    const other = { ...publication("draft"), workspace_id: "workspace-2" };
    globalThis.fetch = (async () => Response.json([other])) as unknown as typeof fetch;
    await expect(
      client.fetchQuery(publicationActivityOptions(workspaceId, "draft")),
    ).rejects.toMatchObject({
      name: "OpenPostQueryError",
      message: "This post is not in the selected workspace",
      status: 404,
    });
    expect(client.getQueryData(detailKey)).toBeUndefined();
    expect(
      client.getQueryData(openPostQueryKeys.publications.detail("workspace-2", publicationId)),
    ).toBeUndefined();
  });
});

function publication(
  status: string,
  revision = 5,
  updatedAt = "2026-09-01T12:00:00Z",
): Publication {
  return {
    id: publicationId,
    revision,
    status,
    updated_at: updatedAt,
    workspace_id: workspaceId,
  } as Publication;
}

function deferResponse(data: Publication | Publication[]) {
  const started = Promise.withResolvers<void>();
  const response = Promise.withResolvers<Response>();
  globalThis.fetch = (async () => {
    started.resolve();
    return response.promise;
  }) as unknown as typeof fetch;
  return { started: started.promise, respond: () => response.resolve(Response.json(data)) };
}
