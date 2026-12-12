import type { QueryClient } from "@tanstack/react-query";
import {
  openPostQueryKeys,
  publicationRefreshKeys,
  seedPublicationDetail,
  type Publication,
  type PublicationRefreshRequest,
  type QueryPageResult,
} from "@openpost/query-catalog";
import { mobileQueryDimensions, queryKeys } from "./query-policy";

export type { Publication } from "@openpost/query-catalog";

export type CachedPublication = {
  data: Publication;
  updatedAt: number;
};

export function findCachedPublication(
  queryClient: QueryClient,
  workspaceId: string,
  publicationId: string,
): CachedPublication | undefined {
  let match: CachedPublication | undefined;
  const queryCache = queryClient.getQueryCache();
  const queries = [
    ...queryCache.findAll({ queryKey: openPostQueryKeys.publications.list(workspaceId) }),
    ...queryCache.findAll({ queryKey: openPostQueryKeys.calendar.all(workspaceId) }),
  ];

  for (const query of queries) {
    const publications = cachedPublications(query.state.data);
    if (!publications) continue;
    const publication = publications.find(
      (candidate) => candidate.id === publicationId && candidate.workspace_id === workspaceId,
    );
    if (!publication || (match && match.updatedAt >= query.state.dataUpdatedAt)) continue;
    match = { data: publication, updatedAt: query.state.dataUpdatedAt };
  }

  return match;
}

function cachedPublications(data: unknown): Publication[] | undefined {
  if (Array.isArray(data)) return data as Publication[];
  if (!data || typeof data !== "object" || !("items" in data) || !Array.isArray(data.items)) {
    return undefined;
  }
  return data.items as Publication[];
}

export function cacheCreatedPublication(
  queryClient: QueryClient,
  workspaceId: string,
  publication: Publication,
): void {
  seedPublicationDetail(queryClient, publication, workspaceId);
  queryClient.setQueryData<QueryPageResult<Publication>>(
    queryKeys.publicationActivity(workspaceId, "draft"),
    (current) => {
      if (!current) return undefined;
      const alreadyCached = current.items.some((candidate) => candidate.id === publication.id);
      return {
        ...current,
        items: [
          publication,
          ...current.items.filter((candidate) => candidate.id !== publication.id),
        ].slice(0, mobileQueryDimensions.publicationPage.limit),
        total: current.total + (alreadyCached ? 0 : 1),
      };
    },
  );
}

export async function invalidatePublicationData(
  queryClient: QueryClient,
  request: PublicationRefreshRequest,
): Promise<void> {
  await Promise.all(
    publicationRefreshKeys(request).map((filter) => queryClient.invalidateQueries(filter)),
  );
}
