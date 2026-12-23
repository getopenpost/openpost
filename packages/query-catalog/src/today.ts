import type { components } from "@openpost/api-contract";
import type { QueryFunctionContext } from "@tanstack/query-core";
import { throwIfAborted } from "./caller-abort";
import { capturePublicationListCacheContext, seedPublicationDetail } from "./cache";
import { openPostWorkspaceKey } from "./keys";
import { openPostQueryPolicy, queryStaleTime } from "./policies";

export type Today = components["schemas"]["Today"];
export type TodayDay = components["schemas"]["TodayDay"];

export interface TodayQueryAPI {
  today(workspaceId: string, signal: AbortSignal): Promise<Today>;
}

export const todayQueryKeys = {
  // Any change to a post can change the day, so it lives with the post lists.
  today: (workspaceId: string) =>
    openPostWorkspaceKey(workspaceId, "publications", "list", "today"),
};

export function todayQueryOptions(api: TodayQueryAPI, workspaceId: string) {
  const queryKey = todayQueryKeys.today(workspaceId);
  return {
    ...openPostQueryPolicy(queryStaleTime),
    queryKey,
    enabled: Boolean(workspaceId),
    queryFn: async ({ client, signal }: QueryFunctionContext<typeof queryKey>) => {
      const listContext = capturePublicationListCacheContext(client, workspaceId);
      const today = await api.today(workspaceId, signal);
      throwIfAborted(signal);
      for (const publication of [
        ...(today.days ?? []).flatMap((day) => day.posts ?? []),
        ...(today.failed.posts ?? []),
        ...(today.drafts ?? []),
        ...(today.repeats ?? []),
      ]) {
        seedPublicationDetail(client, publication, workspaceId, listContext);
      }
      return today;
    },
  };
}
