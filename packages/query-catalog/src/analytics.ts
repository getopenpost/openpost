import type { components } from "@openpost/api-contract";
import type { InfiniteData, QueryFunctionContext } from "@tanstack/query-core";
import { openPostWorkspaceKey } from "./keys";
import { openPostQueryPolicy, queryStaleTime } from "./policies";

export type AnalyticsOverview = components["schemas"]["Overview"];
export type AnalyticsTopPosts = components["schemas"]["TopPosts"];
export type AnalyticsPostResult = components["schemas"]["ContentOverview"];
export type AnalyticsRangeDays = 0 | 7 | 30 | 90 | 365;
export type AnalyticsSort = "engagement" | "views" | "visibility" | "newest";

export type AnalyticsCalendarPreset = "month_to_date" | "last_month";

// Custom analytics bounds are inclusive UTC dates on every client.
export function analyticsCalendarPresetRange(
  preset: AnalyticsCalendarPreset,
  now: Date = new Date(),
): { days: 0; from: string; to: string } {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  const from = new Date(Date.UTC(year, month - (preset === "last_month" ? 1 : 0), 1));
  const to = preset === "last_month" ? new Date(Date.UTC(year, month, 0)) : now;
  return { days: 0, from: from.toISOString().slice(0, 10), to: to.toISOString().slice(0, 10) };
}

export interface AnalyticsFilters {
  readonly days: AnalyticsRangeDays;
  readonly from?: string;
  readonly to?: string;
  readonly accountId?: string;
  readonly accountIds?: readonly string[];
  readonly sort?: AnalyticsSort;
  readonly limit?: number;
}

/** The posts behind a chart's bars, each bar holding `step` days. */
export interface AnalyticsTopPostsFilters extends Pick<
  AnalyticsFilters,
  "days" | "from" | "to" | "accountIds"
> {
  readonly measure: "visibility" | "engagement";
  readonly step: number;
}

export interface AnalyticsQueryAPI {
  getAnalyticsOverview(
    workspaceId: string,
    filters: NormalizedAnalyticsFilters,
    cursor: string,
    signal: AbortSignal,
  ): Promise<AnalyticsOverview>;
}

export interface AnalyticsTopPostsQueryAPI {
  getAnalyticsTopPosts(
    workspaceId: string,
    filters: AnalyticsTopPostsFilters,
    signal: AbortSignal,
  ): Promise<AnalyticsTopPosts>;
}

export interface PostResultsQueryAPI {
  getPostResults(
    workspaceId: string,
    publicationId: string,
    signal: AbortSignal,
  ): Promise<AnalyticsPostResult[]>;
}

export const analyticsQueryKeys = {
  all: (workspaceId: string) => openPostWorkspaceKey(workspaceId, "analytics"),
  overview: (workspaceId: string, filters: AnalyticsFilters) =>
    openPostWorkspaceKey(workspaceId, "analytics", "overview", normalizeAnalyticsFilters(filters)),
  topPosts: (workspaceId: string, filters: AnalyticsTopPostsFilters) =>
    openPostWorkspaceKey(workspaceId, "analytics", "top-posts", {
      ...filters,
      accountIds: [...(filters.accountIds ?? [])].sort(),
    }),
  post: (workspaceId: string, publicationId: string) =>
    openPostWorkspaceKey(workspaceId, "analytics", "post", publicationId),
};

/** The posts behind each bar of the chart. The overview leaves them out to stay small. */
export function analyticsTopPostsQueryOptions(
  api: AnalyticsTopPostsQueryAPI,
  workspaceId: string,
  filters: AnalyticsTopPostsFilters,
) {
  const queryKey = analyticsQueryKeys.topPosts(workspaceId, filters);
  return {
    ...openPostQueryPolicy(queryStaleTime),
    queryKey,
    enabled: Boolean(workspaceId),
    queryFn: ({ signal }: QueryFunctionContext<typeof queryKey>) =>
      api.getAnalyticsTopPosts(workspaceId, filters, signal),
  };
}

/** Stored results of one post, each beside its account's usual. */
export function postResultsQueryOptions(
  api: PostResultsQueryAPI,
  workspaceId: string,
  publicationId: string,
) {
  const queryKey = analyticsQueryKeys.post(workspaceId, publicationId);
  return {
    ...openPostQueryPolicy(queryStaleTime),
    queryKey,
    enabled: Boolean(workspaceId && publicationId),
    queryFn: ({ signal }: QueryFunctionContext<typeof queryKey>) =>
      api.getPostResults(workspaceId, publicationId, signal),
  };
}

export function analyticsOverviewQueryOptions(
  api: Pick<AnalyticsQueryAPI, "getAnalyticsOverview">,
  workspaceId: string,
  filters: AnalyticsFilters,
) {
  const normalized = normalizeAnalyticsFilters(filters);
  const queryKey = analyticsQueryKeys.overview(workspaceId, normalized);
  return {
    ...openPostQueryPolicy(queryStaleTime),
    queryKey,
    enabled: Boolean(workspaceId),
    initialPageParam: "",
    placeholderData: (
      previous: InfiniteData<AnalyticsOverview, string> | undefined,
      previousQuery: { queryKey: typeof queryKey } | undefined,
    ) => (previousQuery?.queryKey[3] === workspaceId ? previous : undefined),
    queryFn: ({ pageParam, signal }: QueryFunctionContext<typeof queryKey, string>) =>
      api.getAnalyticsOverview(workspaceId, normalized, pageParam, signal),
    getNextPageParam: (lastPage: AnalyticsOverview) => lastPage.content_next_cursor || undefined,
  };
}

export type NormalizedAnalyticsFilters = ReturnType<typeof normalizeAnalyticsFilters> & {
  readonly from?: string;
  readonly to?: string;
};

export function normalizeAnalyticsFilters(filters: AnalyticsFilters) {
  const accountIds = [
    ...new Set(
      [...(filters.accountIds ?? []), filters.accountId ?? ""]
        .map((id) => id.trim())
        .filter(Boolean),
    ),
  ].sort();
  return {
    days: filters.days,
    ...(filters.from || filters.to ? { from: filters.from ?? "", to: filters.to ?? "" } : {}),
    accountId: accountIds.length === 1 ? (accountIds[0] ?? "") : "",
    accountIds,
    sort: filters.sort ?? "engagement",
    limit: filters.limit ?? 50,
  } as const;
}
