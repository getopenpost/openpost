import type { components, paths } from "@openpost/api-contract";
import type { QueryFunctionContext } from "@tanstack/query-core";
import { openPostQueryPolicy, queryStaleTime, stableQueryStaleTime } from "./policies";

export type AISpendQuery = NonNullable<paths["/admin/ai-spend"]["get"]["parameters"]["query"]>;
type HealthQuery = NonNullable<paths["/admin/provider-health"]["get"]["parameters"]["query"]>;
type HealthWindow = NonNullable<HealthQuery["hours"]>;
export type InstanceOverview = components["schemas"]["InstanceOverviewResponse"];
export type InstanceUserPage = components["schemas"]["InstanceUserPage"];
export type AIPrompts = components["schemas"]["AIPromptsResponse"];
export type InstanceSettings = components["schemas"]["InstanceSettingsResponse"];
export type ProviderApp = components["schemas"]["ProviderAppResponse"];
export type UpdateStatus = components["schemas"]["UpdateStatusResponse"];
export type AdminUsersQuery = NonNullable<paths["/admin/users"]["get"]["parameters"]["query"]>;

export interface InstanceUsersFilters {
  readonly page: number;
  readonly perPage: number;
  readonly search?: string;
  readonly sort: NonNullable<AdminUsersQuery["sort"]>;
  readonly direction: "asc" | "desc";
}

export interface AdminQueryAPI {
  getAISpend(
    query: AISpendQuery,
    signal: AbortSignal,
  ): Promise<components["schemas"]["SpendReport"]>;
  getProviderHealth(
    hours: HealthWindow,
    signal: AbortSignal,
  ): Promise<components["schemas"]["ProviderHealthReport"]>;
  getInstanceOverview(signal: AbortSignal): Promise<InstanceOverview>;
  listInstanceUsers(
    filters: NormalizedInstanceUsersFilters,
    signal: AbortSignal,
  ): Promise<InstanceUserPage>;
  getAIPrompts(signal: AbortSignal): Promise<AIPrompts>;
  getInstanceSettings(signal: AbortSignal): Promise<InstanceSettings>;
  listProviderApps(signal: AbortSignal): Promise<ProviderApp[]>;
  getUpdateStatus(signal: AbortSignal): Promise<UpdateStatus>;
}

const adminRoot = ["openpost", "v1", "admin"] as const;

export const adminQueryKeys = {
  all: adminRoot,
  aiSpend: (userID: string, query: AISpendQuery) =>
    [...adminRoot, "ai-spend", userID, query] as const,
  providerHealth: (userID: string, hours: HealthWindow) =>
    [...adminRoot, "provider-health", userID, hours] as const,
  overview: () => [...adminRoot, "overview"] as const,
  usersRoot: () => [...adminRoot, "users"] as const,
  users: (filters: InstanceUsersFilters) =>
    [...adminRoot, "users", normalizeInstanceUsersFilters(filters)] as const,
  aiPrompts: () => [...adminRoot, "ai-prompts"] as const,
  instanceSettings: () => [...adminRoot, "instance-settings"] as const,
  providerApps: () => [...adminRoot, "provider-apps"] as const,
  updateStatus: () => [...adminRoot, "update-status"] as const,
};

export function aiSpendQueryOptions(
  api: Pick<AdminQueryAPI, "getAISpend">,
  userID: string,
  query: AISpendQuery,
) {
  const queryKey = adminQueryKeys.aiSpend(userID, query);
  return {
    ...openPostQueryPolicy(queryStaleTime),
    queryKey,
    gcTime: 0,
    queryFn: ({ signal }: QueryFunctionContext<typeof queryKey>) => api.getAISpend(query, signal),
  };
}

export function providerHealthQueryOptions(
  api: Pick<AdminQueryAPI, "getProviderHealth">,
  userID: string,
  hours: HealthWindow,
) {
  const queryKey = adminQueryKeys.providerHealth(userID, hours);
  return {
    ...openPostQueryPolicy(queryStaleTime),
    queryKey,
    // Drop operator incident identifiers as soon as the panel closes.
    gcTime: 0,
    queryFn: ({ signal }: QueryFunctionContext<typeof queryKey>) =>
      api.getProviderHealth(hours, signal),
  };
}

export function instanceOverviewQueryOptions(api: Pick<AdminQueryAPI, "getInstanceOverview">) {
  const queryKey = adminQueryKeys.overview();
  return {
    ...openPostQueryPolicy(queryStaleTime),
    queryKey,
    queryFn: ({ signal }: QueryFunctionContext<typeof queryKey>) => api.getInstanceOverview(signal),
  };
}

export function instanceUsersQueryOptions(
  api: Pick<AdminQueryAPI, "listInstanceUsers">,
  filters: InstanceUsersFilters,
) {
  const normalized = normalizeInstanceUsersFilters(filters);
  const queryKey = adminQueryKeys.users(normalized);
  return {
    ...openPostQueryPolicy(queryStaleTime),
    queryKey,
    placeholderData: (previous: InstanceUserPage | undefined) => previous,
    queryFn: ({ signal }: QueryFunctionContext<typeof queryKey>) =>
      api.listInstanceUsers(normalized, signal),
  };
}

export function aiPromptsQueryOptions(api: Pick<AdminQueryAPI, "getAIPrompts">) {
  const queryKey = adminQueryKeys.aiPrompts();
  return {
    ...openPostQueryPolicy(queryStaleTime),
    queryKey,
    queryFn: ({ signal }: QueryFunctionContext<typeof queryKey>) => api.getAIPrompts(signal),
  };
}

export function instanceSettingsQueryOptions(api: Pick<AdminQueryAPI, "getInstanceSettings">) {
  const queryKey = adminQueryKeys.instanceSettings();
  return {
    ...openPostQueryPolicy(queryStaleTime),
    queryKey,
    queryFn: ({ signal }: QueryFunctionContext<typeof queryKey>) => api.getInstanceSettings(signal),
  };
}

export function providerAppsQueryOptions(api: Pick<AdminQueryAPI, "listProviderApps">) {
  const queryKey = adminQueryKeys.providerApps();
  return {
    ...openPostQueryPolicy(stableQueryStaleTime),
    queryKey,
    queryFn: ({ signal }: QueryFunctionContext<typeof queryKey>) => api.listProviderApps(signal),
  };
}

export function updateStatusQueryOptions(api: Pick<AdminQueryAPI, "getUpdateStatus">) {
  const queryKey = adminQueryKeys.updateStatus();
  return {
    ...openPostQueryPolicy(stableQueryStaleTime),
    queryKey,
    queryFn: ({ signal }: QueryFunctionContext<typeof queryKey>) => api.getUpdateStatus(signal),
  };
}

export type NormalizedInstanceUsersFilters = ReturnType<typeof normalizeInstanceUsersFilters>;

export function normalizeInstanceUsersFilters(filters: InstanceUsersFilters) {
  return {
    page: Math.max(1, Math.trunc(filters.page)),
    perPage: Math.max(1, Math.trunc(filters.perPage)),
    search: filters.search?.trim() ?? "",
    sort: filters.sort,
    direction: filters.direction,
  } as const;
}

// Backup streams stay imperative; their small status read follows the same
// actor-scoped cache and cancellation policy as the other admin panels.
export interface InstanceBackupSummary {
  created_at: string;
  app_version: string;
  database_bytes: number;
  media_files: number;
  media_bytes: number;
  schema_version: number;
  staged_at?: string;
}
export interface InstanceBackupStatus {
  supported: boolean;
  unsupported_reason?: "database" | "storage" | "process_role";
  pending?: InstanceBackupSummary;
  restore_points: Array<{ name: string; created_at: string; bytes: number }>;
}
export function instanceBackupQueryOptions(api: {
  getInstanceBackup(signal: AbortSignal): Promise<InstanceBackupStatus>;
}) {
  const queryKey = [...adminRoot, "backup"] as const;
  return {
    ...openPostQueryPolicy(queryStaleTime),
    queryKey,
    queryFn: ({ signal }: QueryFunctionContext<typeof queryKey>) => api.getInstanceBackup(signal),
  };
}
