import type { components } from "@openpost/api-contract";
import type { QueryFunctionContext } from "@tanstack/query-core";
import { openPostWorkspaceKey } from "./keys";
import { openPostQueryPolicy, queryStaleTime } from "./policies";

export type Findings = components["schemas"]["Findings"];
export type FindingGroup = components["schemas"]["FindingGroup"];
export type Finding = components["schemas"]["Finding"];
export type FindingKind = Finding["kind"];

export interface WorkspaceSearch {
  text: string;
  kind?: FindingKind;
  platform?: string;
  /** RFC 3339. Only what happened since. */
  from?: string;
  sort?: "best" | "newest";
  /** Results in each group. */
  limit?: number;
}

export interface SearchQueryAPI {
  search(workspaceId: string, search: WorkspaceSearch, signal: AbortSignal): Promise<Findings>;
}

export const searchQueryKeys = {
  all: (workspaceId: string) => openPostWorkspaceKey(workspaceId, "search"),
  search: (workspaceId: string, search: WorkspaceSearch) =>
    openPostWorkspaceKey(workspaceId, "search", {
      from: search.from ?? "",
      kind: search.kind ?? "",
      limit: search.limit ?? 20,
      platform: search.platform ?? "",
      sort: search.sort ?? "best",
      text: search.text.trim(),
    }),
};

/** Everything the workspace holds that answers one search, ranked by the server. */
export function searchQueryOptions(
  api: SearchQueryAPI,
  workspaceId: string,
  search: WorkspaceSearch,
) {
  const queryKey = searchQueryKeys.search(workspaceId, search);
  return {
    ...openPostQueryPolicy(queryStaleTime),
    queryKey,
    enabled: Boolean(workspaceId && search.text.trim()),
    queryFn: ({ signal }: QueryFunctionContext<typeof queryKey>) =>
      api.search(workspaceId, { ...search, text: search.text.trim() }, signal),
  };
}
