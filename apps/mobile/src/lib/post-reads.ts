import {
  appBootstrapQueryOptions,
  createOpenPostQueryError,
  freePostingTimesQueryOptions,
  schedulingPublicationsQueryOptions,
  type SchedulingQueryAPI,
} from "@openpost/query-catalog";
import { useQuery } from "@tanstack/react-query";

import { api } from "./api/client";
import { readAppBootstrap } from "./app-bootstrap";
import { useWorkspaceId } from "./queries";
import { mobileQueryTransportRequest } from "./query-api";
import { getServer } from "./server";

const SEARCH_LIMIT = 30;

const reads: Pick<SchedulingQueryAPI, "listFreePostingTimes" | "listPublications"> = {
  async listFreePostingTimes(workspaceId, { from, to }, abortSignal) {
    const { data, error, response } = await mobileQueryTransportRequest(abortSignal, (signal) =>
      api().GET("/posting-schedules/free-times", {
        signal,
        params: { query: { workspace_id: workspaceId, from, to } },
      }),
    );
    if (error || !data)
      throw createOpenPostQueryError(response.status, error, "Could not load free times");
    return data.times ?? [];
  },
  async listPublications(workspaceId, { search, limit }, abortSignal) {
    const { data, error, response } = await mobileQueryTransportRequest(abortSignal, (signal) =>
      api().GET("/publications", {
        signal,
        params: { query: { workspace_id: workspaceId, search, limit } },
      }),
    );
    if (error || !data)
      throw createOpenPostQueryError(response.status, error, "Could not search posts");
    return data;
  },
};

/** Posting times nothing holds yet, between two workspace days, both included. */
export function useFreeTimes(from: string, to: string, enabled: boolean) {
  const options = freePostingTimesQueryOptions(reads, useWorkspaceId() ?? "", { from, to });
  return useQuery({ ...options, enabled: enabled && options.enabled });
}

/** Posts of every status whose title or text holds these words. */
export function usePostSearch(words: string) {
  const search = words.trim();
  const options = schedulingPublicationsQueryOptions(reads, useWorkspaceId() ?? "", {
    search,
    limit: SEARCH_LIMIT,
  });
  return useQuery({ ...options, enabled: options.enabled && Boolean(search) });
}

/** The first day of the workspace's week. Sunday is 0. */
export function useWeekStart(): number {
  const workspaceId = useWorkspaceId();
  const { data } = useQuery({
    ...appBootstrapQueryOptions(
      {
        getAppBootstrap: (preferred, signal) => {
          const server = getServer();
          if (!server) throw new Error("No server selected");
          return readAppBootstrap(server.baseUrl, preferred, signal);
        },
      },
      workspaceId,
    ),
    enabled: Boolean(workspaceId),
    select: (bootstrap) => bootstrap.selected_workspace_settings?.week_start,
  });
  return data ?? 0;
}
