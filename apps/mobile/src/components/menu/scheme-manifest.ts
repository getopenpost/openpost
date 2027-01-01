import { themeQueryKeys } from "@openpost/query-catalog";

import { getWorkspaceId } from "@/lib/api/token-store";
import { queryClient } from "@/lib/query-client";
import {
  adaptResolvedThemeResponse,
  BUILTIN_THEME_FAMILIES,
  DEFAULT_BUILTIN_THEME_ID,
  type ApiResolvedThemeResponse,
  type NativeThemeManifest,
  type NativeThemeScheme,
} from "@/theme";

/** The workspace's theme in one scheme as it was last read, without the theme provider. */
export function manifestFor(scheme: NativeThemeScheme): NativeThemeManifest {
  const workspaceId = getWorkspaceId();
  const response = workspaceId
    ? queryClient.getQueryData<ApiResolvedThemeResponse>(
        themeQueryKeys.resolved(workspaceId, scheme),
      )
    : undefined;
  if (response && workspaceId) {
    const adapted = adaptResolvedThemeResponse({
      cacheIdentity: `${response.source}:${response.id}:${response.revision}:${response.scheme}`,
      response,
      workspaceId,
    });
    const manifest = adapted.ok ? adapted.contract.manifests[scheme] : undefined;
    if (manifest) return manifest;
  }
  return BUILTIN_THEME_FAMILIES[DEFAULT_BUILTIN_THEME_ID].manifests[scheme]!;
}
