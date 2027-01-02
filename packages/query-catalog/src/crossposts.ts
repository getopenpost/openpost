import type { components } from "@openpost/api-contract";
import type { InfiniteData, QueryFunctionContext } from "@tanstack/query-core";
import type { QueryCachePlan } from "./cache-plan";
import { openPostWorkspaceKey } from "./keys";
import { liveQueryStaleTime, openPostQueryPolicy } from "./policies";

export type CrosspostSettings = components["schemas"]["CrosspostSettings"];
export type CrosspostOrigin = components["schemas"]["CrosspostOrigin"];
export type CrosspostRule = components["schemas"]["CrosspostRule"];
export type CrosspostRuleInput = Omit<
  components["schemas"]["CreateCrosspostRuleInputBody"],
  "$schema" | "workspace_id"
>;
export type CrosspostItem = components["schemas"]["CrosspostItem"];
export type CrosspostItemDestination = components["schemas"]["CrosspostItemDestination"];
export type CrosspostItemPage = components["schemas"]["CrosspostItemPage"];

export interface CrosspostQueryAPI {
  getCrosspostSettings(workspaceId: string, signal: AbortSignal): Promise<CrosspostSettings>;
  listCrosspostItems(
    workspaceId: string,
    cursor: string,
    signal: AbortSignal,
  ): Promise<CrosspostItemPage>;
}

const root = (workspaceId: string) => openPostWorkspaceKey(workspaceId, "crossposts");

export const crosspostQueryKeys = {
  all: root,
  settings: (workspaceId: string) => [...root(workspaceId), "settings"] as const,
  items: (workspaceId: string) => [...root(workspaceId), "items"] as const,
};

export function crosspostSettingsQueryOptions(
  api: Pick<CrosspostQueryAPI, "getCrosspostSettings">,
  workspaceId: string,
) {
  const queryKey = crosspostQueryKeys.settings(workspaceId);
  return {
    ...openPostQueryPolicy(liveQueryStaleTime),
    queryKey,
    enabled: Boolean(workspaceId),
    queryFn: ({ signal }: QueryFunctionContext<typeof queryKey>) =>
      api.getCrosspostSettings(workspaceId, signal),
  };
}

/** Posts that were noticed, newest first. */
export function crosspostItemsInfiniteQueryOptions(
  api: Pick<CrosspostQueryAPI, "listCrosspostItems">,
  workspaceId: string,
) {
  const queryKey = crosspostQueryKeys.items(workspaceId);
  return {
    ...openPostQueryPolicy(liveQueryStaleTime),
    queryKey,
    enabled: Boolean(workspaceId),
    initialPageParam: "",
    queryFn: ({ pageParam, signal }: QueryFunctionContext<typeof queryKey, string>) =>
      api.listCrosspostItems(workspaceId, pageParam, signal),
    getNextPageParam: (lastPage: CrosspostItemPage) => lastPage.next_cursor || undefined,
  };
}

/** Whether the server still works on a listed post by itself. A draft that asks waits for a person. */
export function crosspostItemsMoving(
  data: InfiniteData<CrosspostItemPage, string> | undefined,
): boolean {
  const moving = (state: string) => state === "waiting" || state === "scheduled";
  return Boolean(
    data?.pages.some(({ items }) =>
      items.some(
        (item) => moving(item.state) || item.destinations.some(({ state }) => moving(state)),
      ),
    ),
  );
}

/** A rule decides what is listed, and a draft changes the post it was made from. */
export function crosspostMutationCachePlan(workspaceId: string): QueryCachePlan {
  return { invalidate: [{ queryKey: crosspostQueryKeys.all(workspaceId) }] };
}
