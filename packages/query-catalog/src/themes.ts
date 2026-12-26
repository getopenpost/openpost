import type { components } from "@openpost/api-contract";
import type { QueryFunctionContext } from "@tanstack/query-core";
import { openPostWorkspaceKey } from "./keys";
import { capabilityStaleTime, openPostQueryPolicy, queryStaleTime } from "./policies";
import type { QueryCachePlan } from "./cache-plan";

export type ThemeSummary = components["schemas"]["ThemeSummary"];
export type ThemeSummaryPage = components["schemas"]["ThemeSummaryPage"];
export type OrganizationTheme = components["schemas"]["Theme"];
export type PublishedThemeCatalogItem = components["schemas"]["PublishedThemeCatalogItem"];
export type ThemeManifest = components["schemas"]["ThemeManifest"];
export type ResolvedTheme = components["schemas"]["ResolvedTheme"];
export type ThemeSettings = components["schemas"]["ThemeSettings"];
export type OrganizationThemeSettings = components["schemas"]["OrganizationThemeSettings"];
export type CreateThemeInput = components["schemas"]["CreateThemeInputBody"];
export type UpdateThemeDraftInput = components["schemas"]["UpdateThemeDraftInputBody"];
export type PublishThemeInput = components["schemas"]["PublishThemeInputBody"];
export type RollbackThemeInput = components["schemas"]["RollbackThemeInputBody"];
export type UpdateOrganizationThemeSettingsInput =
  components["schemas"]["UpdateOrganizationThemeSettingsInputBody"];
export type UpdateWorkspaceThemeAssignmentInput =
  components["schemas"]["UpdateWorkspaceThemeAssignmentInputBody"];

export interface ThemeQueryAPI {
  listBuiltInThemes(signal: AbortSignal): Promise<ThemeManifest[]>;
  listOrganizationThemes(
    workspaceId: string,
    organizationId: string,
    cursor: string,
    signal: AbortSignal,
  ): Promise<ThemeSummaryPage>;
  getOrganizationTheme(
    workspaceId: string,
    organizationId: string,
    themeId: string,
    signal: AbortSignal,
  ): Promise<OrganizationTheme>;
  listAvailableThemes(workspaceId: string, signal: AbortSignal): Promise<ThemeSummaryPage>;
  getAvailableCustomTheme(
    workspaceId: string,
    themeId: string,
    revision: number,
    signal: AbortSignal,
  ): Promise<PublishedThemeCatalogItem>;
  resolveTheme(
    workspaceId: string,
    scheme: ResolvedThemeScheme,
    signal: AbortSignal,
  ): Promise<ResolvedTheme>;
  getThemeSettings(workspaceId: string, signal: AbortSignal): Promise<ThemeSettings>;
}

export const themeQueryKeys = {
  builtIns: () => ["openpost", "v1", "themes", "built-ins"] as const,
  lists: (workspaceId: string) => openPostWorkspaceKey(workspaceId, "themes", "list"),
  list: (workspaceId: string, cursor = "") =>
    openPostWorkspaceKey(workspaceId, "themes", "list", { cursor }),
  infiniteList: (workspaceId: string) =>
    openPostWorkspaceKey(workspaceId, "themes", "list", "pages"),
  detail: (workspaceId: string, themeId: string) =>
    openPostWorkspaceKey(workspaceId, "themes", "detail", themeId),
  available: (workspaceId: string) => openPostWorkspaceKey(workspaceId, "themes", "available"),
  availableDetail: (workspaceId: string, themeId: string, revision?: number) =>
    openPostWorkspaceKey(workspaceId, "themes", "available", themeId, {
      revision: revision ?? 0,
    }),
  resolved: (workspaceId: string, scheme: string) =>
    openPostWorkspaceKey(workspaceId, "themes", "resolved", { scheme }),
  resolvedScope: (workspaceId: string) => openPostWorkspaceKey(workspaceId, "themes", "resolved"),
  settings: (workspaceId: string) => openPostWorkspaceKey(workspaceId, "themes", "settings"),
};

export function builtInThemesQueryOptions(api: Pick<ThemeQueryAPI, "listBuiltInThemes">) {
  const queryKey = themeQueryKeys.builtIns();
  return {
    ...openPostQueryPolicy(capabilityStaleTime),
    queryKey,
    queryFn: ({ signal }: QueryFunctionContext<typeof queryKey>) => api.listBuiltInThemes(signal),
  };
}

export function organizationThemesQueryOptions(
  api: Pick<ThemeQueryAPI, "listOrganizationThemes">,
  workspaceId: string,
  organizationId: string,
  cursor = "",
) {
  const queryKey = themeQueryKeys.list(workspaceId, cursor);
  return {
    ...openPostQueryPolicy(queryStaleTime),
    queryKey,
    enabled: Boolean(workspaceId) && Boolean(organizationId),
    queryFn: ({ signal }: QueryFunctionContext<typeof queryKey>) =>
      api.listOrganizationThemes(workspaceId, organizationId, cursor, signal),
  };
}

export function organizationThemesInfiniteQueryOptions(
  api: Pick<ThemeQueryAPI, "listOrganizationThemes">,
  workspaceId: string,
  organizationId: string,
) {
  const queryKey = themeQueryKeys.infiniteList(workspaceId);
  return {
    ...openPostQueryPolicy(queryStaleTime),
    queryKey,
    enabled: Boolean(workspaceId && organizationId),
    initialPageParam: "",
    queryFn: ({ signal, pageParam }: QueryFunctionContext<typeof queryKey, string>) =>
      api.listOrganizationThemes(workspaceId, organizationId, pageParam, signal),
    getNextPageParam: (page: ThemeSummaryPage) => page.next_cursor || undefined,
  };
}

export function organizationThemeQueryOptions(
  api: Pick<ThemeQueryAPI, "getOrganizationTheme">,
  workspaceId: string,
  organizationId: string,
  themeId: string,
) {
  const queryKey = themeQueryKeys.detail(workspaceId, themeId);
  return {
    ...openPostQueryPolicy(queryStaleTime),
    queryKey,
    enabled: Boolean(workspaceId) && Boolean(organizationId) && Boolean(themeId),
    queryFn: ({ signal }: QueryFunctionContext<typeof queryKey>) =>
      api.getOrganizationTheme(workspaceId, organizationId, themeId, signal),
  };
}

export function availableThemesQueryOptions(
  api: Pick<ThemeQueryAPI, "listAvailableThemes">,
  workspaceId: string,
) {
  const queryKey = themeQueryKeys.available(workspaceId);
  return {
    ...openPostQueryPolicy(queryStaleTime),
    queryKey,
    enabled: Boolean(workspaceId),
    queryFn: ({ signal }: QueryFunctionContext<typeof queryKey>) =>
      api.listAvailableThemes(workspaceId, signal),
  };
}

export function availableThemeQueryOptions(
  api: Pick<ThemeQueryAPI, "getAvailableCustomTheme">,
  workspaceId: string,
  themeId: string,
  revision: number,
) {
  const queryKey = themeQueryKeys.availableDetail(workspaceId, themeId, revision);
  return {
    ...openPostQueryPolicy(queryStaleTime),
    queryKey,
    enabled: Boolean(workspaceId) && Boolean(themeId) && Number.isFinite(revision),
    queryFn: ({ signal }: QueryFunctionContext<typeof queryKey>) =>
      api.getAvailableCustomTheme(workspaceId, themeId, revision, signal),
  };
}

export type ResolvedThemeScheme = "light" | "dark";

function normalizeResolvedScheme(scheme: string): ResolvedThemeScheme {
  const normalized = scheme.trim().toLowerCase();
  if (normalized === "light" || normalized === "dark") return normalized;
  throw new Error(`Cannot resolve theme for unknown scheme "${scheme}" (expected light or dark)`);
}

export function resolvedThemeQueryOptions(
  api: Pick<ThemeQueryAPI, "resolveTheme">,
  workspaceId: string,
  scheme: ResolvedThemeScheme,
) {
  const normalizedScheme = normalizeResolvedScheme(scheme);
  const queryKey = themeQueryKeys.resolved(workspaceId, normalizedScheme);
  return {
    ...openPostQueryPolicy(queryStaleTime),
    queryKey,
    enabled: Boolean(workspaceId),
    queryFn: ({ signal }: QueryFunctionContext<typeof queryKey>) =>
      api.resolveTheme(workspaceId, normalizedScheme, signal),
  };
}

export function themeSettingsQueryOptions(
  api: Pick<ThemeQueryAPI, "getThemeSettings">,
  workspaceId: string,
) {
  const queryKey = themeQueryKeys.settings(workspaceId);
  return {
    ...openPostQueryPolicy(queryStaleTime),
    queryKey,
    enabled: Boolean(workspaceId),
    queryFn: ({ signal }: QueryFunctionContext<typeof queryKey>) =>
      api.getThemeSettings(workspaceId, signal),
  };
}

/**
 * Every theme write can change the workspace-visible resolution, the library
 * lists, the edited detail, and the assignment settings, so one shared plan
 * keeps publishes, rollbacks, assignments, and deletes consistent.
 */
export function themeMutationCachePlan(workspaceId: string, themeId?: string): QueryCachePlan {
  return {
    invalidate: [
      { queryKey: themeQueryKeys.lists(workspaceId) },
      // A published revision never changes, so only the list of them can be stale.
      { queryKey: themeQueryKeys.available(workspaceId), exact: true },
      { queryKey: themeQueryKeys.settings(workspaceId) },
      { queryKey: themeQueryKeys.resolvedScope(workspaceId) },
      ...(themeId ? [{ queryKey: themeQueryKeys.detail(workspaceId, themeId) }] : []),
    ],
  };
}
