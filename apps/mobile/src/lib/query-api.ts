import {
  createOpenPostQueryError,
  collectVideoProjectSummaries,
  scratchpadQueryOptions,
  type OpenPostQueryAPI,
  type AppBrandingQueryAPI,
  type QueryPageResult,
  type VideoProjectQueryAPI,
  type AnalyticsQueryAPI,
  type PublicationBuildQueryAPI,
  type VoiceProfileQueryAPI,
  type PublicationReviewQueryAPI,
  type SchedulingQueryAPI,
  type ThemeQueryAPI,
  type TodayQueryAPI,
  type TrackedLinkQueryAPI,
} from "@openpost/query-catalog";

import { api, captureApiRequestIdentity, settleApiUnauthorized, type Api } from "./api/client";

type QueryTransport = Pick<Api, "GET">;
type MobileQueryAPI = AppBrandingQueryAPI &
  Pick<
    OpenPostQueryAPI,
    | "getPublication"
    | "listAccounts"
    | "listActivityPublications"
    | "listCalendarPublications"
    | "listSocialSets"
    | "listWorkspaces"
  > &
  Pick<VideoProjectQueryAPI, "listVideoProjectSummaries"> &
  AnalyticsQueryAPI &
  Pick<SchedulingQueryAPI, "listFreePostingTimes" | "listPublications"> &
  Pick<ThemeQueryAPI, "resolveTheme"> &
  TodayQueryAPI &
  TrackedLinkQueryAPI &
  VoiceProfileQueryAPI & {
    listPublicationReviews: PublicationReviewQueryAPI["list"];
    getPublicationBuild: PublicationBuildQueryAPI["get"];
  };

type QueryTransportResponse<T> = {
  data?: T | null;
  error?: unknown;
  response: Response;
};

type QueryRequest<T> = (signal: AbortSignal) => Promise<QueryTransportResponse<T>>;

export async function mobileQueryTransportRequest<T>(
  signal: AbortSignal,
  request: QueryRequest<T>,
): Promise<QueryTransportResponse<T>> {
  const identity = captureApiRequestIdentity();
  const result = await request(signal);
  await settleApiUnauthorized(identity, result.response);
  return result;
}

export function createMobileQueryAPI(getTransport: () => QueryTransport): MobileQueryAPI {
  return {
    getAppBranding(workspaceId, abortSignal) {
      return queryData(abortSignal, "Could not load app branding", (signal) =>
        getTransport().GET("/app-branding/{workspace_id}", {
          signal,
          params: { path: { workspace_id: workspaceId } },
        }),
      );
    },
    resolveTheme(workspaceId, scheme, abortSignal) {
      return queryData(abortSignal, "Could not load the workspace theme", (signal) =>
        getTransport().GET("/themes/resolved", {
          signal,
          params: { query: { workspace_id: workspaceId, scheme } },
        }),
      );
    },
    async listFreePostingTimes(workspaceId, { from, to }, abortSignal) {
      const data = await queryData(abortSignal, "Could not load free times", (signal) =>
        getTransport().GET("/posting-schedules/free-times", {
          signal,
          params: { query: { workspace_id: workspaceId, from, to } },
        }),
      );
      return data.times ?? [];
    },
    listPublications(workspaceId, { search, limit }, abortSignal) {
      return queryData(abortSignal, "Could not search posts", (signal) =>
        getTransport().GET("/publications", {
          signal,
          params: { query: { workspace_id: workspaceId, search, limit } },
        }),
      );
    },
    today(workspaceId, abortSignal) {
      return queryData(abortSignal, "Could not load today", (signal) =>
        getTransport().GET("/today", {
          signal,
          params: { query: { workspace_id: workspaceId } },
        }),
      );
    },
    async listPublicationReviews(workspaceId, publicationId, abortSignal) {
      const data = await queryData(abortSignal, "Could not load client reviews", (signal) =>
        getTransport().GET("/publications/{id}/reviews", {
          signal,
          params: { path: { id: publicationId } },
        }),
      );
      if (
        data.some((row) => row.workspace_id !== workspaceId || row.publication_id !== publicationId)
      )
        throw new Error("Review workspace does not match this post.");
      return data;
    },
    async getPublicationBuild(workspaceId, id, abortSignal) {
      const data = await queryData(abortSignal, "Could not load these posts", (signal) =>
        getTransport().GET("/publication-builds/{id}", {
          signal,
          params: { path: { id } },
        }),
      );
      if (data.workspace_id !== workspaceId)
        throw new Error("These posts belong to another Workspace.");
      return data;
    },
    getLinkLibrary(workspaceId, filter, abortSignal) {
      return queryData(abortSignal, "Could not load links", (signal) =>
        getTransport().GET("/workspaces/{workspace_id}/links", {
          signal,
          params: {
            path: { workspace_id: workspaceId },
            query: {
              q: filter.q || undefined,
              origin: filter.origin,
              limit: filter.limit,
              offset: filter.offset,
            },
          },
        }),
      );
    },
    getLinkReport(workspaceId, filter, abortSignal) {
      return queryData(abortSignal, "Could not load clicks", (signal) =>
        getTransport().GET("/workspaces/{workspace_id}/links/report", {
          signal,
          params: {
            path: { workspace_id: workspaceId },
            query: {
              link_id: filter.link_id || undefined,
              publication_id: filter.publication_id || undefined,
              days: filter.days,
            },
          },
        }),
      );
    },
    listVoiceProfiles(workspaceId, abortSignal) {
      return queryData(abortSignal, "Could not load voices", (signal) =>
        getTransport().GET("/voice-profiles", {
          signal,
          params: { query: { workspace_id: workspaceId } },
        }),
      );
    },
    getAnalyticsOverview(workspaceId, filters, cursor, abortSignal) {
      return queryData(abortSignal, "Could not load analytics", (signal) =>
        getTransport().GET("/analytics", {
          signal,
          params: {
            query: {
              workspace_id: workspaceId,
              days: filters.days,
              from: filters.from || undefined,
              to: filters.to || undefined,
              account_id: filters.accountId || undefined,
              account_ids: filters.accountIds.join(",") || undefined,
              sort: filters.sort,
              cursor: cursor || undefined,
              limit: filters.limit,
            },
          },
        }),
      );
    },
    listWorkspaces(abortSignal) {
      return queryData(abortSignal, "Could not load workspaces", (signal) =>
        getTransport().GET("/workspaces", { signal }),
      );
    },
    getPublication(_workspaceId, publicationId, abortSignal) {
      return queryData(abortSignal, "Could not load post", (signal) =>
        getTransport().GET("/publications/{id}", {
          signal,
          params: { path: { id: publicationId } },
        }),
      );
    },
    async listActivityPublications(workspaceId, activity, page, abortSignal) {
      const { data, response } = await queryGET(abortSignal, "Could not load posts", (signal) =>
        getTransport().GET("/publications", {
          signal,
          params: {
            query: {
              workspace_id: workspaceId,
              activity_bucket: activity,
              search: page.search?.trim() || undefined,
              social_account_id: page.accountId || undefined,
              limit: page.limit,
              cursor: page.cursor || undefined,
            },
          },
        }),
      );
      return queryPage(data, response);
    },
    listCalendarPublications(workspaceId, range, abortSignal) {
      return queryData(abortSignal, "Could not load calendar", (signal) =>
        getTransport().GET("/publications", {
          signal,
          params: {
            query: {
              workspace_id: workspaceId,
              calendar_from: range.from,
              calendar_before: range.before,
              limit: range.limit,
            },
          },
        }),
      );
    },
    listAccounts(workspaceId, abortSignal) {
      return queryData(abortSignal, "Could not load accounts", (signal) =>
        getTransport().GET("/accounts", {
          signal,
          params: { query: { workspace_id: workspaceId } },
        }),
      );
    },
    listSocialSets(workspaceId, abortSignal) {
      return queryData(abortSignal, "Could not load social sets", (signal) =>
        getTransport().GET("/social-sets", {
          signal,
          params: { query: { workspace_id: workspaceId } },
        }),
      );
    },
    listVideoProjectSummaries(workspaceId, includeTrash, abortSignal) {
      const transport = getTransport();
      return collectVideoProjectSummaries((cursor) =>
        queryGET(abortSignal, "Could not load Video Projects", async (signal) => {
          const options = {
            signal,
            params: { query: { workspace_id: workspaceId, include_trash: includeTrash, cursor } },
          };
          const summaries = await transport.GET("/video-project-summaries", options);
          if (cursor || summaries.response.status !== 404) return summaries;
          // Native clients may connect to self-hosted servers predating summary reads.
          const legacy = await transport.GET("/video-projects", options);
          return {
            ...legacy,
            data: legacy.data?.map((row) => {
              if (!("document" in row)) return row;
              const { document, ...metadata } = row;
              const family =
                document && typeof document === "object" && "schemaFamily" in document
                  ? document.schemaFamily
                  : "";
              return { ...metadata, schema_family: typeof family === "string" ? family : "" };
            }),
          };
        }),
      );
    },
  };
}

async function queryGET<T>(signal: AbortSignal, fallback: string, request: QueryRequest<T>) {
  const { data, error, response } = await mobileQueryTransportRequest(signal, request);
  if (error || data === null || data === undefined)
    throw createOpenPostQueryError(response?.status, error, fallback);
  return { data, response };
}

async function queryData<T>(
  signal: AbortSignal,
  fallback: string,
  request: QueryRequest<T>,
): Promise<T> {
  const { data } = await queryGET(signal, fallback, request);
  return data;
}

function queryPage<T>(items: T[], response: Response): QueryPageResult<T> {
  const total = Number(response.headers.get("X-Total-Count") ?? items.length);
  return {
    items,
    total: Number.isFinite(total) ? total : items.length,
    nextCursor: response.headers.get("X-Next-Cursor") ?? "",
  };
}

export function scratchpadOptions(workspaceId: string) {
  return scratchpadQueryOptions(async (query, abortSignal) => {
    const page = await queryData(abortSignal, "Could not load your ideas", (signal) =>
      api().GET("/scratchpad", { signal, params: { query } }),
    );
    if (page.items?.some((item) => item.workspace_id !== workspaceId))
      throw new Error("These items belong to another Workspace.");
    return page;
  }, workspaceId);
}

export const mobileQueryAPI = createMobileQueryAPI(api);
