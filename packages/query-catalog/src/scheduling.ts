import { throwIfAborted } from "./caller-abort";
import type { components } from "@openpost/api-contract";
import type { QueryClient, QueryFunctionContext } from "@tanstack/query-core";
import type { QueryPageResult } from "./api";
import {
  capturePublicationListCacheContext,
  comparePublicationFreshness,
  requirePublicationWorkspace,
  seedPublicationDetail,
} from "./cache";
import { openPostWorkspaceKey } from "./keys";
import { openPostQueryPolicy, queryStaleTime } from "./policies";

export type SchedulingPublication = components["schemas"]["PublicationResponse"];
export type PublicationHistoryEvent = components["schemas"]["PublicationLifecycleEventResponse"];
export type PostingSchedule = components["schemas"]["PostingScheduleResponse"];
export type NextPostingSlot = components["schemas"]["NextAvailableSlotOutputBody"];
export type FreePostingTime = components["schemas"]["FreePostingTime"];
export type RepostAutomationSettings = components["schemas"]["SettingsResponse"];
export type PublishingOptions = components["schemas"]["PublishingOptionsOutputBody"];

export interface PublicationFilters {
  readonly status?: string;
  readonly contentProfile?: string;
  readonly platform?: string;
  readonly search?: string;
  readonly createdFrom?: string;
  readonly createdBefore?: string;
  readonly calendarFrom?: string;
  readonly calendarBefore?: string;
  readonly limit?: number;
  readonly allPages?: boolean;
}

export interface FreePostingTimesInput {
  /** First and last workspace-local day, as YYYY-MM-DD. */
  readonly from: string;
  readonly to: string;
  /** The post being placed; its own saved time counts as free. */
  readonly publicationId?: string;
  /** Leave out to use the Workspace setting. */
  readonly randomDelayMinutes?: number;
}

export interface PublicationHistoryPage {
  readonly limit: number;
  readonly cursor?: string;
}

export interface PublicationHistoryPageResult {
  readonly items: PublicationHistoryEvent[];
  readonly nextCursor: string;
}

export interface PublishingOptionsInput {
  readonly accountId: string;
  readonly source: string;
  readonly region: string;
  readonly locale: string;
  readonly limit: number;
  readonly search?: string;
  readonly cursor?: string;
  readonly context: string;
}

export interface SchedulingQueryAPI {
  listUpcomingPublications(
    workspaceId: string,
    limit: number,
    signal: AbortSignal,
  ): Promise<QueryPageResult<SchedulingPublication>>;
  listPublications(
    workspaceId: string,
    filters: NormalizedPublicationFilters,
    signal: AbortSignal,
  ): Promise<SchedulingPublication[]>;
  listPublicationEvents(
    workspaceId: string,
    publicationId: string,
    page: NormalizedPublicationHistoryPage,
    signal: AbortSignal,
  ): Promise<PublicationHistoryPageResult>;
  listPostingSchedules(workspaceId: string, signal: AbortSignal): Promise<PostingSchedule[]>;
  getNextPostingSlot(workspaceId: string, signal: AbortSignal): Promise<NextPostingSlot>;
  listFreePostingTimes(
    workspaceId: string,
    input: FreePostingTimesInput,
    signal: AbortSignal,
  ): Promise<FreePostingTime[]>;
  getRepostAutomation(workspaceId: string, signal: AbortSignal): Promise<RepostAutomationSettings>;
  getPublishingOptions(
    workspaceId: string,
    input: NormalizedPublishingOptionsInput,
    signal: AbortSignal,
  ): Promise<PublishingOptions>;
}

export const schedulingQueryKeys = {
  upcoming: (workspaceId: string, limit: number) =>
    openPostWorkspaceKey(workspaceId, "publications", "list", "upcoming", limit),
  publicationLists: (workspaceId: string) =>
    openPostWorkspaceKey(workspaceId, "publications", "list", "scheduling"),
  publications: (workspaceId: string, filters: PublicationFilters) =>
    openPostWorkspaceKey(
      workspaceId,
      "publications",
      "list",
      "scheduling",
      normalizePublicationFilters(filters),
    ),
  publicationEventsRoot: (workspaceId: string, publicationId: string) =>
    openPostWorkspaceKey(workspaceId, "publications", "detail", publicationId, "events"),
  publicationEvents: (workspaceId: string, publicationId: string, page: PublicationHistoryPage) =>
    openPostWorkspaceKey(
      workspaceId,
      "publications",
      "detail",
      publicationId,
      "events",
      normalizePublicationHistoryPage(page),
    ),
  postingSchedules: (workspaceId: string) => openPostWorkspaceKey(workspaceId, "posting-schedules"),
  nextPostingSlot: (workspaceId: string) =>
    openPostWorkspaceKey(workspaceId, "posting-schedules", "next-slot"),
  // Every change to a post or its date can take or free a time, so these live with the post lists.
  freePostingTimesRoot: (workspaceId: string) =>
    openPostWorkspaceKey(workspaceId, "publications", "list", "free-times"),
  freePostingTimes: (workspaceId: string, input: FreePostingTimesInput) =>
    openPostWorkspaceKey(workspaceId, "publications", "list", "free-times", {
      from: input.from,
      to: input.to,
      publicationId: input.publicationId ?? "",
      randomDelayMinutes: input.randomDelayMinutes ?? null,
    }),
  repostAutomation: (workspaceId: string) => openPostWorkspaceKey(workspaceId, "repost-automation"),
  publishingOptions: (workspaceId: string, input: PublishingOptionsInput) =>
    openPostWorkspaceKey(workspaceId, "publishing-options", normalizePublishingOptionsInput(input)),
};

export function upcomingPublicationsQueryOptions(
  api: Pick<SchedulingQueryAPI, "listUpcomingPublications">,
  workspaceId: string,
  limit: number,
) {
  const queryKey = schedulingQueryKeys.upcoming(workspaceId, limit);
  return {
    ...openPostQueryPolicy(queryStaleTime),
    queryKey,
    enabled: Boolean(workspaceId),
    queryFn: async ({ client, signal }: QueryFunctionContext<typeof queryKey>) => {
      const listContext = capturePublicationListCacheContext(client, workspaceId);
      const page = await api.listUpcomingPublications(workspaceId, limit, signal);
      throwIfAborted(signal);
      for (const publication of page.items) {
        seedPublicationDetail(client, publication, workspaceId, listContext);
      }
      return page;
    },
  };
}

export function schedulingPublicationsQueryOptions(
  api: Pick<SchedulingQueryAPI, "listPublications">,
  workspaceId: string,
  filters: PublicationFilters,
) {
  const normalized = normalizePublicationFilters(filters);
  const queryKey = schedulingQueryKeys.publications(workspaceId, normalized);
  return {
    ...openPostQueryPolicy(queryStaleTime),
    queryKey,
    enabled: Boolean(workspaceId),
    queryFn: async ({ client, signal }: QueryFunctionContext<typeof queryKey>) => {
      const listContext = capturePublicationListCacheContext(client, workspaceId);
      const publications = await api.listPublications(workspaceId, normalized, signal);
      throwIfAborted(signal);
      for (const publication of publications) {
        seedPublicationDetail(client, publication, workspaceId, listContext);
      }
      return publications;
    },
  };
}

export function publicationEventsQueryOptions(
  api: Pick<SchedulingQueryAPI, "listPublicationEvents">,
  workspaceId: string,
  publicationId: string,
  page: PublicationHistoryPage,
) {
  const normalized = normalizePublicationHistoryPage(page);
  const queryKey = schedulingQueryKeys.publicationEvents(workspaceId, publicationId, normalized);
  return {
    ...openPostQueryPolicy(queryStaleTime),
    queryKey,
    enabled: Boolean(workspaceId && publicationId),
    queryFn: ({ signal }: QueryFunctionContext<typeof queryKey>) =>
      api.listPublicationEvents(workspaceId, publicationId, normalized, signal),
  };
}

export function postingSchedulesQueryOptions(
  api: Pick<SchedulingQueryAPI, "listPostingSchedules">,
  workspaceId: string,
) {
  const queryKey = schedulingQueryKeys.postingSchedules(workspaceId);
  return {
    ...openPostQueryPolicy(queryStaleTime),
    queryKey,
    enabled: Boolean(workspaceId),
    queryFn: ({ signal }: QueryFunctionContext<typeof queryKey>) =>
      api.listPostingSchedules(workspaceId, signal),
  };
}

export function nextPostingSlotQueryOptions(
  api: Pick<SchedulingQueryAPI, "getNextPostingSlot">,
  workspaceId: string,
) {
  const queryKey = schedulingQueryKeys.nextPostingSlot(workspaceId);
  return {
    ...openPostQueryPolicy(queryStaleTime),
    queryKey,
    enabled: Boolean(workspaceId),
    queryFn: ({ signal }: QueryFunctionContext<typeof queryKey>) =>
      api.getNextPostingSlot(workspaceId, signal),
  };
}

export function freePostingTimesQueryOptions(
  api: Pick<SchedulingQueryAPI, "listFreePostingTimes">,
  workspaceId: string,
  input: FreePostingTimesInput,
) {
  const queryKey = schedulingQueryKeys.freePostingTimes(workspaceId, input);
  return {
    ...openPostQueryPolicy(queryStaleTime),
    queryKey,
    enabled: Boolean(workspaceId && input.from && input.to),
    queryFn: ({ signal }: QueryFunctionContext<typeof queryKey>) =>
      api.listFreePostingTimes(workspaceId, input, signal),
  };
}

export function repostAutomationQueryOptions(
  api: Pick<SchedulingQueryAPI, "getRepostAutomation">,
  workspaceId: string,
) {
  const queryKey = schedulingQueryKeys.repostAutomation(workspaceId);
  return {
    ...openPostQueryPolicy(queryStaleTime),
    queryKey,
    enabled: Boolean(workspaceId),
    queryFn: ({ signal }: QueryFunctionContext<typeof queryKey>) =>
      api.getRepostAutomation(workspaceId, signal),
  };
}

export function publicationEventsInfiniteQueryOptions(
  api: Pick<SchedulingQueryAPI, "listPublicationEvents">,
  workspaceId: string,
  publicationId: string,
  page: Pick<PublicationHistoryPage, "limit">,
) {
  const queryKey = schedulingQueryKeys.publicationEvents(workspaceId, publicationId, {
    limit: page.limit,
    cursor: "",
  });
  return {
    ...openPostQueryPolicy(queryStaleTime),
    queryKey,
    enabled: Boolean(workspaceId && publicationId),
    initialPageParam: "",
    queryFn: ({ pageParam, signal }: QueryFunctionContext<typeof queryKey, string>) =>
      api.listPublicationEvents(
        workspaceId,
        publicationId,
        { limit: page.limit, cursor: pageParam },
        signal,
      ),
    getNextPageParam: (lastPage: PublicationHistoryPageResult) => lastPage.nextCursor || undefined,
  };
}

export function publishingOptionsQueryOptions(
  api: Pick<SchedulingQueryAPI, "getPublishingOptions">,
  workspaceId: string,
  input: PublishingOptionsInput,
) {
  const normalized = normalizePublishingOptionsInput(input);
  const queryKey = schedulingQueryKeys.publishingOptions(workspaceId, normalized);
  return {
    ...openPostQueryPolicy(queryStaleTime),
    queryKey,
    enabled: Boolean(workspaceId && normalized.accountId && normalized.source),
    queryFn: ({ signal }: QueryFunctionContext<typeof queryKey>) =>
      api.getPublishingOptions(workspaceId, normalized, signal),
  };
}

export type NormalizedPublicationFilters = ReturnType<typeof normalizePublicationFilters>;
export type NormalizedPublicationHistoryPage = ReturnType<typeof normalizePublicationHistoryPage>;
export type NormalizedPublishingOptionsInput = ReturnType<typeof normalizePublishingOptionsInput>;

export function normalizePublicationFilters(filters: PublicationFilters) {
  return {
    status: filters.status?.trim() ?? "",
    contentProfile: filters.contentProfile?.trim() ?? "",
    platform: filters.platform?.trim() ?? "",
    search: filters.search?.trim() ?? "",
    createdFrom: filters.createdFrom?.trim() ?? "",
    createdBefore: filters.createdBefore?.trim() ?? "",
    calendarFrom: filters.calendarFrom?.trim() ?? "",
    calendarBefore: filters.calendarBefore?.trim() ?? "",
    limit: filters.limit ?? 200,
    allPages: filters.allPages ?? false,
  } as const;
}

export function normalizePublicationHistoryPage(page: PublicationHistoryPage) {
  return { limit: page.limit, cursor: page.cursor ?? "" } as const;
}

export function normalizePublishingOptionsInput(input: PublishingOptionsInput) {
  return {
    accountId: input.accountId,
    source: input.source,
    region: input.region,
    locale: input.locale,
    limit: input.limit,
    search: input.search?.trim() ?? "",
    cursor: input.cursor ?? "",
    context: input.context,
  } as const;
}

function isUnfilteredDraftSchedulingList(
  filters: unknown,
): filters is NormalizedPublicationFilters {
  if (!filters || typeof filters !== "object") return false;
  const candidate = filters as Partial<NormalizedPublicationFilters>;
  return (
    candidate.status === "draft" &&
    !candidate.contentProfile &&
    !candidate.platform &&
    !candidate.search &&
    !candidate.createdFrom &&
    !candidate.createdBefore &&
    !candidate.calendarFrom &&
    !candidate.calendarBefore
  );
}

/**
 * Patches cached unfiltered draft lists in place from a saved publication response
 * when membership and order can be computed locally. Returns the queries that were
 * reconciled so callers can avoid invalidating and refetching them.
 */
export function reconcileSavedPublicationInSchedulingLists(
  client: QueryClient,
  publication: SchedulingPublication,
  expectedWorkspaceId = publication.workspace_id,
): ReadonlySet<object> {
  const incoming = requirePublicationWorkspace(publication, expectedWorkspaceId);
  const reconciled = new Set<object>();
  const queries = client.getQueryCache().findAll({
    queryKey: schedulingQueryKeys.publicationLists(expectedWorkspaceId),
  });

  for (const query of queries) {
    const current = query.state.data;
    if (!Array.isArray(current)) continue;
    const filters = query.queryKey[query.queryKey.length - 1];
    if (!isUnfilteredDraftSchedulingList(filters)) continue;

    const list = current as SchedulingPublication[];
    const existingIndex = list.findIndex((item) => item.id === incoming.id);
    if (!filters.allPages && (existingIndex < 0 || incoming.status !== "draft")) continue;

    let next: SchedulingPublication[];
    if (incoming.status === "draft") {
      if (existingIndex >= 0) {
        const existing = list[existingIndex]!;
        if (comparePublicationFreshness(existing, incoming) === "current") {
          reconciled.add(query);
          continue;
        }
        next = list.slice();
        next[existingIndex] = incoming;
        if (existing.created_at !== incoming.created_at) {
          next.sort((left, right) => right.created_at.localeCompare(left.created_at));
        }
      } else {
        next = [incoming, ...list].sort((left, right) =>
          right.created_at.localeCompare(left.created_at),
        );
      }
    } else if (existingIndex >= 0) {
      next = list.filter((item) => item.id !== incoming.id);
    } else {
      reconciled.add(query);
      continue;
    }

    client.setQueryData(query.queryKey, next);
    reconciled.add(query);
  }

  return reconciled;
}
