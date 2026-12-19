import type { components, paths } from "@openpost/api-contract";
import type { QueryFunctionContext } from "@tanstack/query-core";
import { openPostWorkspaceKey } from "./keys";
import { openPostQueryPolicy, stableQueryStaleTime } from "./policies";

export type AccountProvider = NonNullable<
  paths["/accounts/providers"]["get"]["responses"][200]["content"]["application/json"]
>[number];
export interface AccountCatalogQueryAPI {
  connectionLinks(
    workspaceId: string,
    signal: AbortSignal,
  ): Promise<components["schemas"]["LinkInfo"][]>;
  publishingReadiness(
    workspaceId: string,
    signal: AbortSignal,
  ): Promise<components["schemas"]["ProviderReadinessOutputBody"]>;
  zernioSettings(
    workspaceId: string,
    signal: AbortSignal,
  ): Promise<components["schemas"]["ZernioSettings"]>;
  listAccountProviders(workspaceId: string, signal: AbortSignal): Promise<AccountProvider[]>;
}

export const accountCatalogQueryKeys = {
  connectionLinks: (workspaceId: string) => openPostWorkspaceKey(workspaceId, "connection-links"),
  publishingReadiness: (workspaceId: string) =>
    openPostWorkspaceKey(workspaceId, "publishing-readiness"),
  zernioSettings: (workspaceId: string) => openPostWorkspaceKey(workspaceId, "zernio-settings"),
  providers: (workspaceId: string) => openPostWorkspaceKey(workspaceId, "account-providers"),
};

export function connectionLinksQueryOptions(
  api: Pick<AccountCatalogQueryAPI, "connectionLinks">,
  workspaceId: string,
) {
  const queryKey = accountCatalogQueryKeys.connectionLinks(workspaceId);
  return {
    ...openPostQueryPolicy(0),
    queryKey,
    gcTime: 0,
    retry: false,
    queryFn: ({ signal }: QueryFunctionContext<typeof queryKey>) =>
      api.connectionLinks(workspaceId, signal),
  };
}

export function isAccountProvidersQueryKey(queryKey: readonly unknown[]): boolean {
  return (
    queryKey[0] === "openpost" &&
    queryKey[1] === "v1" &&
    queryKey[2] === "workspace" &&
    typeof queryKey[3] === "string" &&
    queryKey[4] === "account-providers"
  );
}

export function publishingReadinessQueryOptions(
  api: Pick<AccountCatalogQueryAPI, "publishingReadiness">,
  workspaceId: string,
) {
  const queryKey = accountCatalogQueryKeys.publishingReadiness(workspaceId);
  return {
    ...openPostQueryPolicy(),
    queryKey,
    queryFn: ({ signal }: QueryFunctionContext<typeof queryKey>) =>
      api.publishingReadiness(workspaceId, signal),
  };
}

export function accountProvidersQueryOptions(
  api: Pick<AccountCatalogQueryAPI, "listAccountProviders">,
  workspaceId: string,
) {
  const queryKey = accountCatalogQueryKeys.providers(workspaceId);
  return {
    ...openPostQueryPolicy(stableQueryStaleTime),
    queryKey,
    queryFn: ({ signal }: QueryFunctionContext<typeof queryKey>) =>
      api.listAccountProviders(workspaceId, signal),
  };
}

export function zernioSettingsQueryOptions(
  api: Pick<AccountCatalogQueryAPI, "zernioSettings">,
  workspaceId: string,
) {
  const queryKey = accountCatalogQueryKeys.zernioSettings(workspaceId);
  return {
    ...openPostQueryPolicy(0),
    queryKey,
    // Opening the admin form reads current settings. A reconnect must not reset unsaved choices.
    gcTime: 0,
    refetchOnReconnect: false,
    retry: false,
    queryFn: ({ signal }: QueryFunctionContext<typeof queryKey>) =>
      api.zernioSettings(workspaceId, signal),
  };
}
