import type { paths } from "@openpost/api-contract";
import type { QueryFunctionContext } from "@tanstack/query-core";
import { openPostQueryPolicy, stableQueryStaleTime } from "./policies";

export type FeedbackConfig =
  paths["/feedback/config"]["get"]["responses"][200]["content"]["application/json"];

export interface FeedbackQueryAPI {
  getFeedbackConfig(signal: AbortSignal): Promise<FeedbackConfig>;
  getFounderUnread(
    signal: AbortSignal,
  ): Promise<
    paths["/feedback/conversation/unread"]["get"]["responses"][200]["content"]["application/json"]
  >;
}

export const feedbackQueryKeys = {
  configuration: () => ["openpost", "v1", "feedback", "configuration"] as const,
};

export function feedbackConfigQueryOptions(api: Pick<FeedbackQueryAPI, "getFeedbackConfig">) {
  const queryKey = feedbackQueryKeys.configuration();
  return {
    ...openPostQueryPolicy(stableQueryStaleTime),
    queryKey,
    queryFn: ({ signal }: QueryFunctionContext<typeof queryKey>) => api.getFeedbackConfig(signal),
  };
}

type FounderHistory =
  paths["/feedback/conversation"]["get"]["responses"][200]["content"]["application/json"];

export const founderUnreadKey = (userID: string) =>
  ["openpost", "v1", "feedback", "unread", userID] as const;

export function founderUnreadOptions(
  userID: string,
  api: Pick<FeedbackQueryAPI, "getFounderUnread">,
) {
  const queryKey = founderUnreadKey(userID);
  return {
    ...openPostQueryPolicy(0),
    queryKey,
    refetchInterval: 20_000,
    refetchOnWindowFocus: true,
    queryFn: ({ signal }: QueryFunctionContext<typeof queryKey>) => api.getFounderUnread(signal),
  };
}

export function founderHistoryOptions(
  userID: string,
  read: (before: number | undefined, signal: AbortSignal) => Promise<FounderHistory>,
) {
  const queryKey = ["openpost", "v1", "feedback", "conversation", userID] as const;
  return {
    ...openPostQueryPolicy(0),
    queryKey,
    initialPageParam: undefined as number | undefined,
    queryFn: ({ pageParam, signal }: QueryFunctionContext<typeof queryKey, number | undefined>) =>
      read(pageParam, signal),
    getNextPageParam: (page: FounderHistory) =>
      page.has_older ? Number(page.messages[0]?.id) : undefined,
  };
}
