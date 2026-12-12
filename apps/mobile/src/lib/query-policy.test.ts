import { describe, expect, test } from "bun:test";
import { onlineManager, QueryClient, QueryObserver } from "@tanstack/react-query";
import {
  createOpenPostQueryError,
  OpenPostQueryError,
  openPostQueryKeys,
  openPostQueryPolicy,
  queryStaleTime,
  type QueryPageResult,
} from "@openpost/query-catalog";

import {
  cacheCreatedPublication,
  findCachedPublication,
  invalidatePublicationData,
  type Publication,
} from "./query-cache";
import { networkStateIsOnline, queryKeys } from "./query-policy";
import {
  captureWorkspaceQueryScope,
  getQueryActorRevision,
  markQueryActorChanged,
  markQuerySessionChanged,
  queryActorScopeIsCurrent,
  querySessionIsCurrent,
  requireCurrentQueryActor,
  requireCurrentQuerySession,
  subscribeQueryActor,
  workspaceQueryScopeIsCurrent,
} from "./query-session";

const standardQueryPolicy = openPostQueryPolicy(queryStaleTime);

describe("mobile query policy", () => {
  test("keeps status and server problem detail on query failures", () => {
    const problem = { detail: "  The post is no longer available.  " };
    const error = createOpenPostQueryError(404, problem, "Could not load post");

    expect(error).toBeInstanceOf(OpenPostQueryError);
    expect(error.message).toBe("The post is no longer available.");
    expect(error.detail).toBe("The post is no longer available.");
    expect(error.status).toBe(404);
    expect(error.cause).toBe(problem);

    const fallback = createOpenPostQueryError(undefined, { detail: "   " }, "Could not load post");
    expect(fallback.message).toBe("Could not load post");
    expect(fallback.detail).toBe("Could not load post");
    expect(fallback.status).toBeUndefined();
  });

  test("treats a connected network without a failed reachability check as online", () => {
    expect(networkStateIsOnline({ isConnected: true, isInternetReachable: true })).toBe(true);
    expect(networkStateIsOnline({ isConnected: true })).toBe(true);
    expect(networkStateIsOnline({ isConnected: false, isInternetReachable: false })).toBe(false);
    expect(networkStateIsOnline({ isConnected: true, isInternetReachable: false })).toBe(false);
    expect(networkStateIsOnline({})).toBe(false);
  });
});

describe("publication cache handoff", () => {
  test("cancels a draft read started during creation before seeding and refreshing", async () => {
    onlineManager.setOnline(true);
    const client = new QueryClient();
    const draftKey = queryKeys.publicationActivity("workspace-1", "draft");
    const existing = publication("publication-1", "draft");
    const created = publication("publication-2", "draft");
    let calls = 0;
    let firstRequestSignal: AbortSignal | undefined;
    const started = Promise.withResolvers<void>();

    client.setQueryData(draftKey, publicationPage(existing), { updatedAt: 1 });
    await client.cancelQueries({ queryKey: draftKey, exact: true });
    const observer = new QueryObserver<QueryPageResult<Publication>, OpenPostQueryError>(client, {
      ...standardQueryPolicy,
      staleTime: 0,
      queryKey: draftKey,
      queryFn: ({ signal }) => {
        calls += 1;
        if (calls > 1) return Promise.resolve(publicationPage(created, existing));
        firstRequestSignal = signal;
        started.resolve();
        return new Promise<QueryPageResult<Publication>>((_, reject) => {
          signal.addEventListener(
            "abort",
            () => reject(new DOMException("cancelled", "AbortError")),
            { once: true },
          );
        });
      },
    });
    const unsubscribe = observer.subscribe(() => undefined);

    await started.promise;
    await client.cancelQueries({ queryKey: draftKey, exact: true });
    cacheCreatedPublication(client, "workspace-1", created);
    await invalidatePublicationData(client, {
      workspaceId: "workspace-1",
      activities: ["draft"],
    });

    expect(firstRequestSignal?.aborted).toBe(true);
    expect(calls).toBe(2);
    expect(
      client.getQueryData<QueryPageResult<Publication>>(draftKey)?.items.map(({ id }) => id),
    ).toEqual(["publication-2", "publication-1"]);
    unsubscribe();
    client.clear();
  });

  test("uses a publication already loaded by any list as detail data", () => {
    const client = new QueryClient();
    const scheduled = publication("publication-1", "scheduled");
    client.setQueryData(
      openPostQueryKeys.calendar.range("workspace-1", "2026-09-01", "2026-10-01", 200),
      [scheduled],
      { updatedAt: 1234 },
    );
    const draft = publication("publication-2", "draft");
    client.setQueryData(
      queryKeys.publicationActivity("workspace-1", "draft"),
      { items: [draft], total: 1, nextCursor: "" },
      { updatedAt: 4321 },
    );

    expect(findCachedPublication(client, "workspace-1", scheduled.id)).toEqual({
      data: scheduled,
      updatedAt: 1234,
    });
    expect(findCachedPublication(client, "workspace-1", draft.id)).toEqual({
      data: draft,
      updatedAt: 4321,
    });
    expect(findCachedPublication(client, "workspace-2", scheduled.id)).toBeUndefined();
    client.clear();
  });
});

describe("query session scope", () => {
  test("separates actor reconciliation from current Workspace UI state", () => {
    const scope = captureWorkspaceQueryScope("workspace-1");
    const actorRevisions: number[] = [];
    const unsubscribe = subscribeQueryActor(() => actorRevisions.push(getQueryActorRevision()));
    expect(querySessionIsCurrent(scope)).toBe(true);
    expect(workspaceQueryScopeIsCurrent(scope, "workspace-1")).toBe(true);
    expect(workspaceQueryScopeIsCurrent(scope, "workspace-2")).toBe(false);
    expect(() => requireCurrentQuerySession(scope)).not.toThrow();

    markQuerySessionChanged();
    expect(querySessionIsCurrent(scope)).toBe(false);
    expect(queryActorScopeIsCurrent(scope)).toBe(true);
    expect(() => requireCurrentQueryActor(scope)).not.toThrow();

    const currentScope = captureWorkspaceQueryScope("workspace-2");

    markQueryActorChanged();

    expect(actorRevisions).toEqual([getQueryActorRevision()]);
    expect(queryActorScopeIsCurrent(currentScope)).toBe(false);
    expect(workspaceQueryScopeIsCurrent(currentScope, "workspace-2")).toBe(false);
    expect(() => requireCurrentQueryActor(currentScope)).toThrow("signed-in session changed");
    unsubscribe();
  });
});

function publication(id: string, status: string): Publication {
  return {
    id,
    revision: 1,
    status,
    updated_at: "2026-09-01T12:00:00Z",
    workspace_id: "workspace-1",
  } as Publication;
}

function publicationPage(...items: Publication[]): QueryPageResult<Publication> {
  return { items, total: items.length, nextCursor: "" };
}
