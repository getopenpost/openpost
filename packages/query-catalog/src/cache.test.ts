import { InfiniteQueryObserver, QueryClient } from "@tanstack/query-core";
import { describe, expect, it, vi } from "vitest";
import {
  activityPublicationsQueryOptions,
  mediaListInfiniteQueryOptions,
  mediaQueryKeys,
  openPostQueryDefaults,
  openPostQueryKeys,
  publicationDetailQueryOptions,
  reconcileMediaListItemMutation,
  reconcileSavedPublicationInSchedulingLists,
  schedulingQueryKeys,
  seedPublicationDetail,
  type MediaListItem,
  type Publication,
} from "./index";

describe("publication detail cache ordering", () => {
  it("does not let an older list response overwrite a newer detail value", async () => {
    const list = deferred<{ items: Publication[]; total: number; nextCursor: string }>();
    const listPublications = vi.fn(() => list.promise);
    const client = new QueryClient({ defaultOptions: openPostQueryDefaults });
    const pending = client.fetchQuery(
      activityPublicationsQueryOptions(
        { listActivityPublications: listPublications },
        "workspace-1",
        "scheduled",
        { limit: 40 },
      ),
    );
    await vi.waitFor(() => expect(listPublications).toHaveBeenCalledOnce());

    const current = publication("published", 2, "2026-09-02T12:00:00Z");
    seedPublicationDetail(client, current, "workspace-1");
    list.resolve({
      items: [publication("scheduled", 1, "2026-09-02T11:00:00Z")],
      total: 1,
      nextCursor: "",
    });
    await pending;

    expect(
      client.getQueryData(openPostQueryKeys.publications.detail("workspace-1", "publication-1")),
    ).toEqual(current);
  });

  it("keeps a detail write that settles while an ambiguous list request is in flight", async () => {
    const list = deferred<{ items: Publication[]; total: number; nextCursor: string }>();
    const listPublications = vi.fn(() => list.promise);
    const client = new QueryClient({ defaultOptions: openPostQueryDefaults });
    const pending = client.fetchQuery(
      activityPublicationsQueryOptions(
        { listActivityPublications: listPublications },
        "workspace-1",
        "scheduled",
        { limit: 40 },
      ),
    );
    await vi.waitFor(() => expect(listPublications).toHaveBeenCalledOnce());

    const current = publication("published", 2, "2026-09-02T12:00:00Z");
    seedPublicationDetail(client, current, "workspace-1");
    list.resolve({
      items: [publication("scheduled", 2, "2026-09-02T12:00:00Z")],
      total: 1,
      nextCursor: "",
    });
    await pending;

    expect(
      client.getQueryData(openPostQueryKeys.publications.detail("workspace-1", "publication-1")),
    ).toEqual(current);
  });

  it("does not let a stale detail request overwrite a value written after it started", async () => {
    const detail = deferred<Publication>();
    const getPublication = vi.fn(() => detail.promise);
    const client = new QueryClient({ defaultOptions: openPostQueryDefaults });
    const pending = client.fetchQuery(
      publicationDetailQueryOptions({ getPublication }, "workspace-1", "publication-1"),
    );
    await vi.waitFor(() => expect(getPublication).toHaveBeenCalledOnce());

    const current = publication("published", 2, "2026-09-02T12:00:00Z");
    seedPublicationDetail(client, current, "workspace-1");
    detail.resolve(publication("scheduled", 1, "2026-09-02T11:00:00Z"));

    await expect(pending).resolves.toEqual(current);
    expect(
      client.getQueryData(openPostQueryKeys.publications.detail("workspace-1", "publication-1")),
    ).toEqual(current);
  });
});

describe("media infinite list query options", () => {
  it("pages past 100 files and reconciles item updates across loaded pages", async () => {
    const total = 125;
    const allItems: MediaListItem[] = Array.from({ length: total }, (_, index) => ({
      id: `media-${index + 1}`,
      workspace_id: "workspace-1",
      mime_type: "image/jpeg",
      original_filename: `photo-${index + 1}.jpg`,
      is_favorite: false,
    })) as MediaListItem[];
    const listMedia = vi.fn(async (_workspaceId, filters) => ({
      media: allItems.slice(filters.offset, filters.offset + filters.limit),
      total,
    }));
    const client = new QueryClient({ defaultOptions: openPostQueryDefaults });
    const options = mediaListInfiniteQueryOptions({ listMedia }, "workspace-1", {
      assetKind: "library",
      limit: 40,
    });

    const observer = new InfiniteQueryObserver(client, options);
    const unsubscribe = observer.subscribe(() => undefined);
    await client.fetchInfiniteQuery(options);
    while (observer.getCurrentResult().hasNextPage) {
      await observer.fetchNextPage();
    }
    unsubscribe();

    const data = client.getQueryData<{ pages: { media: MediaListItem[]; total: number }[] }>(
      mediaQueryKeys.infiniteList("workspace-1", { assetKind: "library", limit: 40 }),
    );
    const ids = data?.pages.flatMap((page) => page.media.map((item) => item.id)) ?? [];
    expect(ids).toHaveLength(total);
    expect(ids[124]).toBe("media-125");
    expect(listMedia.mock.calls.map(([, filters]) => filters.offset)).toEqual([0, 40, 80, 120]);

    await reconcileMediaListItemMutation(client, {
      workspaceId: "workspace-1",
      mediaId: "media-125",
      update: (item) => ({ ...item, is_favorite: true }),
    });
    const updated = client.getQueryData<{ pages: { media: MediaListItem[]; total: number }[] }>(
      mediaQueryKeys.infiniteList("workspace-1", { assetKind: "library", limit: 40 }),
    );
    expect(updated?.pages[3]?.media[4]?.is_favorite).toBe(true);
  });
});

describe("reconcileSavedPublicationInSchedulingLists", () => {
  it("patches unfiltered draft lists in place and skips filtered lists", () => {
    const client = new QueryClient({ defaultOptions: openPostQueryDefaults });
    const sidebarKey = schedulingQueryKeys.publications("workspace-1", {
      status: "draft",
      limit: 50,
      allPages: true,
    });
    const filteredKey = schedulingQueryKeys.publications("workspace-1", {
      status: "draft",
      search: "launch",
      limit: 50,
      allPages: true,
    });
    const older = {
      ...publication("draft", 1, "2026-09-01T10:00:00Z"),
      id: "draft-1",
      created_at: "2026-09-01T09:00:00Z",
      source_text: "First draft",
    } as Publication;
    const other = {
      ...publication("draft", 1, "2026-09-01T08:00:00Z"),
      id: "draft-0",
      created_at: "2026-09-01T08:00:00Z",
      source_text: "Older draft",
    } as Publication;
    client.setQueryData(sidebarKey, [older, other]);
    client.setQueryData(filteredKey, [older]);

    const updated = {
      ...older,
      revision: 2,
      updated_at: "2026-09-01T10:05:00Z",
      source_text: "Updated draft",
    } as Publication;
    const reconciled = reconcileSavedPublicationInSchedulingLists(client, updated, "workspace-1");

    const sidebarQuery = client.getQueryCache().find({ queryKey: sidebarKey, exact: true })!;
    const filteredQuery = client.getQueryCache().find({ queryKey: filteredKey, exact: true })!;
    expect(reconciled.has(sidebarQuery)).toBe(true);
    expect(reconciled.has(filteredQuery)).toBe(false);
    expect(client.getQueryData(sidebarKey)).toEqual([updated, other]);
    expect(client.getQueryData(filteredKey)).toEqual([older]);

    const created = {
      ...publication("draft", 1, "2026-09-02T10:00:00Z"),
      id: "draft-2",
      created_at: "2026-09-02T10:00:00Z",
      source_text: "Newest draft",
    } as Publication;
    reconcileSavedPublicationInSchedulingLists(client, created, "workspace-1");
    expect(client.getQueryData(sidebarKey)).toEqual([created, updated, other]);

    // Older revisions do not overwrite newer cached entries.
    reconcileSavedPublicationInSchedulingLists(client, older, "workspace-1");
    expect(client.getQueryData(sidebarKey)).toEqual([created, updated, other]);

    // Leaving draft status removes the entry from the draft list.
    const scheduled = { ...updated, revision: 3, status: "scheduled" } as Publication;
    reconcileSavedPublicationInSchedulingLists(client, scheduled, "workspace-1");
    expect(client.getQueryData(sidebarKey)).toEqual([created, other]);
  });
});

function publication(status: string, revision: number, updatedAt: string): Publication {
  return {
    id: "publication-1",
    revision,
    status,
    updated_at: updatedAt,
    workspace_id: "workspace-1",
  } as Publication;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}
