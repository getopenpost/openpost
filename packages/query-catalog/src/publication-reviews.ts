import type { components } from "@openpost/api-contract";
import type { QueryFunctionContext } from "@tanstack/query-core";
import { openPostWorkspaceKey } from "./keys";
import { openPostQueryPolicy, liveQueryStaleTime } from "./policies";

export type PublicationReview = components["schemas"]["PublicationReviewResponse"];
export interface PublicationReviewQueryAPI {
  list(
    workspaceId: string,
    publicationId: string,
    signal: AbortSignal,
  ): Promise<PublicationReview[]>;
  inbox(workspaceId: string, signal: AbortSignal): Promise<PublicationReviewInbox>;
  links(workspaceId: string, publicationId: string, signal: AbortSignal): Promise<ReviewLink[]>;
}
export type PublicationReviewInbox = components["schemas"]["PublicationReviewInboxBody"];
export type ReviewLink = components["schemas"]["ReviewLinkInfo"];
export const publicationReviewKeys = {
  /** Prefix of every review read in a Workspace: per-post histories and the reviewer inbox. */
  all: (workspaceId: string) => openPostWorkspaceKey(workspaceId, "publication-reviews"),
  inbox: (workspaceId: string) =>
    openPostWorkspaceKey(workspaceId, "publication-reviews", "assigned-to-me"),
  links: (workspaceId: string, publicationId = "") =>
    openPostWorkspaceKey(workspaceId, "publication-reviews", "links", publicationId),
  list: (workspaceId: string, publicationId: string) =>
    openPostWorkspaceKey(workspaceId, "publication-reviews", publicationId),
};
export function publicationReviewsQueryOptions(
  api: Pick<PublicationReviewQueryAPI, "list">,
  workspaceId: string,
  publicationId: string,
) {
  const queryKey = publicationReviewKeys.list(workspaceId, publicationId);
  return {
    ...openPostQueryPolicy(liveQueryStaleTime),
    queryKey,
    enabled: Boolean(workspaceId && publicationId),
    queryFn: async ({ signal }: QueryFunctionContext<typeof queryKey>) => {
      const rows = await api.list(workspaceId, publicationId, signal);
      if (
        rows.some((row) => row.workspace_id !== workspaceId || row.publication_id !== publicationId)
      )
        throw new Error("Review workspace does not match this post.");
      return rows;
    },
  };
}

/** Links that let a client approve without an account. One post, or the whole Workspace. */
export function reviewLinksQueryOptions(
  api: Pick<PublicationReviewQueryAPI, "links">,
  workspaceId: string,
  publicationId = "",
) {
  const queryKey = publicationReviewKeys.links(workspaceId, publicationId);
  return {
    ...openPostQueryPolicy(liveQueryStaleTime),
    queryKey,
    enabled: Boolean(workspaceId),
    queryFn: ({ signal }: QueryFunctionContext<typeof queryKey>) =>
      api.links(workspaceId, publicationId, signal),
  };
}

/** Reviews waiting for the caller's decision, oldest first. */
export function publicationReviewInboxQueryOptions(
  api: Pick<PublicationReviewQueryAPI, "inbox">,
  workspaceId: string,
) {
  const queryKey = publicationReviewKeys.inbox(workspaceId);
  return {
    ...openPostQueryPolicy(liveQueryStaleTime),
    queryKey,
    enabled: Boolean(workspaceId),
    queryFn: async ({ signal }: QueryFunctionContext<typeof queryKey>) => {
      const inbox = await api.inbox(workspaceId, signal);
      const items = inbox.items ?? [];
      if (items.some((row) => row.workspace_id !== workspaceId))
        throw new Error("Review workspace does not match this inbox.");
      return { items, has_more: inbox.has_more };
    },
  };
}
