import type { components } from "@openpost/api-contract";
import type { QueryFunctionContext } from "@tanstack/query-core";
import { openPostWorkspaceKey } from "./keys";
import { openPostQueryPolicy, queryStaleTime } from "./policies";

export type Week = components["schemas"]["Week"];

export interface WeekQueryAPI {
  week(workspaceId: string, date: string, signal: AbortSignal): Promise<Week>;
}

export const weekQueryKeys = {
  week: (workspaceId: string, date: string) =>
    openPostWorkspaceKey(workspaceId, "analytics", "week", date),
};

/** Reads the week that holds a local date, or the last whole week without one. */
export function weekQueryOptions(api: WeekQueryAPI, workspaceId: string, date: string) {
  const queryKey = weekQueryKeys.week(workspaceId, date);
  return {
    ...openPostQueryPolicy(queryStaleTime),
    queryKey,
    enabled: Boolean(workspaceId),
    queryFn: ({ signal }: QueryFunctionContext<typeof queryKey>) =>
      api.week(workspaceId, date, signal),
  };
}
