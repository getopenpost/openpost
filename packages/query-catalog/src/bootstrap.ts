import type { components } from "@openpost/api-contract";
import type { QueryClient, QueryFunctionContext } from "@tanstack/query-core";
import { adminQueryKeys } from "./admin";
import type { QueryCachePlan } from "./cache-plan";
import { openPostQueryKeys, openPostWorkspaceKey } from "./keys";
import { organizationQueryKeys } from "./organizations";
import { openPostQueryPolicy, stableQueryStaleTime } from "./policies";

export type AppBootstrap = components["schemas"]["AppBootstrapOutputBody"];
export type AppBootstrapWorkspace = AppBootstrap["workspaces"][number];
export type AppBootstrapWorkspaceSettings = AppBootstrap["selected_workspace_settings"];

export interface AppBootstrapQueryAPI {
  getAppBootstrap(preferredWorkspaceId: string | null, signal: AbortSignal): Promise<AppBootstrap>;
}

type BootstrapCache = Pick<QueryClient, "setQueryData">;

export function normalizePreferredWorkspaceId(workspaceId: string | null | undefined): string {
  return workspaceId?.trim() ?? "";
}

export const openPostBootstrapQueryKeys = {
  appRoot: () => [...openPostQueryKeys.all, "app", "bootstrap"] as const,
  app: (preferredWorkspaceId?: string | null) =>
    [
      ...openPostBootstrapQueryKeys.appRoot(),
      {
        preferredWorkspaceId: normalizePreferredWorkspaceId(preferredWorkspaceId),
      },
    ] as const,
  workspaces: () => [...openPostQueryKeys.all, "workspaces"] as const,
  workspaceSettings: (workspaceId: string) =>
    [...openPostWorkspaceKey(workspaceId), "settings"] as const,
};

export function workspaceCreationCachePlan(): QueryCachePlan {
  return {
    invalidate: [
      { queryKey: openPostBootstrapQueryKeys.appRoot() },
      { queryKey: openPostBootstrapQueryKeys.workspaces(), exact: true },
      { queryKey: adminQueryKeys.overview(), exact: true },
      { queryKey: adminQueryKeys.usersRoot() },
      { queryKey: organizationQueryKeys.all(), exact: true },
    ],
  };
}

export function appBootstrapQueryOptions(
  api: AppBootstrapQueryAPI,
  preferredWorkspaceId?: string | null,
) {
  const normalizedPreferredWorkspaceId = normalizePreferredWorkspaceId(preferredWorkspaceId);
  const queryKey = openPostBootstrapQueryKeys.app(normalizedPreferredWorkspaceId);
  return {
    ...openPostQueryPolicy(stableQueryStaleTime),
    queryKey,
    queryFn: ({ signal }: QueryFunctionContext<typeof queryKey>) =>
      api.getAppBootstrap(normalizedPreferredWorkspaceId || null, signal),
  };
}

export function confirmedBootstrapWorkspaceId(bootstrap: AppBootstrap): string | null {
  const selectedWorkspaceId = bootstrap.selected_workspace_id;
  if (!selectedWorkspaceId) return null;
  return bootstrap.workspaces.some((workspace) => workspace.id === selectedWorkspaceId)
    ? selectedWorkspaceId
    : null;
}

/** Someone who has to accept terms, choose a plan or sign in again waits for the server's word. */
export function bootstrapOpensWorkspace(
  bootstrap: AppBootstrap | undefined,
  workspaceId: string,
): boolean {
  if (!bootstrap?.authenticated || !bootstrap.user || bootstrap.user.legal_acceptance_required)
    return false;
  if (confirmedBootstrapWorkspaceId(bootstrap) !== workspaceId) return false;
  const workspace = bootstrap.workspaces.find(({ id }) => id === workspaceId);
  return Boolean(
    workspace &&
    !workspace.plan_required &&
    !workspace.review_only_access &&
    (!workspace.sso_required || workspace.sso_authenticated),
  );
}

export function seedAppBootstrap(cache: BootstrapCache, bootstrap: AppBootstrap): AppBootstrap {
  cache.setQueryData(openPostBootstrapQueryKeys.workspaces(), bootstrap.workspaces);
  const workspaceId = confirmedBootstrapWorkspaceId(bootstrap);
  if (workspaceId && bootstrap.selected_workspace_settings) {
    cache.setQueryData(
      openPostBootstrapQueryKeys.workspaceSettings(workspaceId),
      bootstrap.selected_workspace_settings,
    );
  }
  return bootstrap;
}
