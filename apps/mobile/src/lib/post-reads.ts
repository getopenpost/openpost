import {
  appBootstrapQueryOptions,
  freePostingTimesQueryOptions,
  schedulingPublicationsQueryOptions,
} from "@openpost/query-catalog";
import { useQuery } from "@tanstack/react-query";

import { readAppBootstrap } from "./app-bootstrap";
import { useWorkspaceId } from "./queries";
import { mobileQueryAPI } from "./query-api";
import { getServer } from "./server";

const SEARCH_LIMIT = 30;

/** Posting times nothing holds yet, between two workspace days, both included. */
export function useFreeTimes(from: string, to: string, enabled: boolean) {
  const options = freePostingTimesQueryOptions(mobileQueryAPI, useWorkspaceId() ?? "", {
    from,
    to,
  });
  return useQuery({ ...options, enabled: enabled && options.enabled });
}

/** Posts of every status whose title or text holds these words. */
export function usePostSearch(words: string) {
  const search = words.trim();
  const options = schedulingPublicationsQueryOptions(mobileQueryAPI, useWorkspaceId() ?? "", {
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
