import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { resolvedThemeQueryOptions } from "@openpost/query-catalog";
import { useQuery } from "@tanstack/react-query";
import { File, Paths } from "expo-file-system";
import * as FileSystem from "expo-file-system/legacy";
import * as Font from "expo-font";
import { useEffect, useMemo, useState, type PropsWithChildren } from "react";
import { useColorScheme } from "react-native";

import { getToken } from "@/lib/api/token-store";
import { mobileQueryAPI } from "@/lib/query-api";
import { getServer } from "@/lib/server";
import { serverHeadersForUrl } from "@/lib/server-headers";
import {
  adaptResolvedThemeResponse,
  NativeThemeRuntime,
  nativeThemeResourcesReady,
  resolveEffectiveScheme,
  stageNativeThemeResources,
  type ApiResolvedThemeResponse,
  type NativeResolvedThemeContract,
  type NativeStagedThemeResources,
  type NativeThemePreference,
  type NativeThemeResourceStageAdapter,
} from "@/theme";

interface ReadyTheme {
  readonly contract: NativeResolvedThemeContract;
  readonly resources: NativeStagedThemeResources | null;
}

/**
 * Draws the app in the theme its workspace has on the web. Until a new one is complete the last one
 * stays, so switching workspace never flashes the default; a theme that fails shows the default.
 */
export function WorkspaceTheme({
  children,
  preference,
  workspaceId,
}: PropsWithChildren<{ preference: NativeThemePreference; workspaceId: string | null }>) {
  const detected = useColorScheme();
  const scheme = resolveEffectiveScheme(preference, detected === "dark" ? "dark" : "light");
  const id = workspaceId ?? "";
  // Both, so changing between light and dark never waits for the network.
  const light = useQuery(resolvedThemeQueryOptions(mobileQueryAPI, id, "light"));
  const dark = useQuery(resolvedThemeQueryOptions(mobileQueryAPI, id, "dark"));
  const query = scheme === "dark" ? dark : light;
  const contract = useMemo(
    () => (query.data && id ? themeContract(query.data, id) : undefined),
    [id, query.data],
  );
  const staged = useStagedResources(contract ?? null);
  const ready: ReadyTheme | null =
    contract && nativeThemeResourcesReady(contract, staged.resources)
      ? { contract, resources: staged.resources }
      : null;
  const [last, setLast] = useState<ReadyTheme | null>(null);
  if (ready ? ready.contract !== last?.contract : !workspaceId && last) setLast(ready);

  const failed = contract === null || staged.failed || (query.isError && !query.data);
  const shown = ready ?? (failed || !workspaceId ? null : last);
  return (
    <NativeThemeRuntime
      contract={shown?.contract ?? null}
      preference={preference}
      stagedResources={shown?.resources ?? null}
      workspaceId={shown?.contract.workspaceId ?? workspaceId}
    >
      {children}
    </NativeThemeRuntime>
  );
}

/** Null when this app cannot draw the theme. */
function themeContract(
  response: ApiResolvedThemeResponse,
  workspaceId: string,
): NativeResolvedThemeContract | null {
  const adapted = adaptResolvedThemeResponse({
    cacheIdentity: `${response.source}:${response.id}:${response.revision}:${response.scheme}`,
    response,
    workspaceId,
  });
  return adapted.ok ? adapted.contract : null;
}

/** Downloads the fonts and pictures of an organization's own theme. Built-in themes have none. */
function useStagedResources(contract: NativeResolvedThemeContract | null) {
  const [state, setState] = useState<{
    contract: NativeResolvedThemeContract;
    resources: NativeStagedThemeResources | null;
    failed: boolean;
  } | null>(null);
  useEffect(() => {
    if (!contract) return;
    const { assets, fonts } = contract.resources;
    if (!assets.length && !fonts.length) return;
    let current = true;
    stageNativeThemeResources({
      adapter: resourceAdapter(contract.revision),
      contract,
      isCurrent: () => current,
    })
      .then((resources) => current && setState({ contract, resources, failed: !resources }))
      .catch(() => current && setState({ contract, resources: null, failed: true }));
    return () => {
      current = false;
    };
  }, [contract]);
  return state && state.contract === contract
    ? { resources: state.resources, failed: state.failed }
    : { resources: null, failed: false };
}

export function purgeWorkspaceThemeFiles() {
  let files;
  try {
    files = Paths.cache.list();
  } catch {
    return;
  }
  for (const file of files) {
    if (file instanceof File && file.name.startsWith("theme-")) {
      try {
        file.delete();
      } catch {
        // The operating system may already have evicted this file.
      }
    }
  }
}

function resourceAdapter(revision: string): NativeThemeResourceStageAdapter {
  return {
    async download(request) {
      const server = getServer();
      const token = getToken();
      if (!server || !token) throw new Error("Signed out while loading the theme");
      const url = new URL(request.sourceUrl, `${server.baseUrl}/`).toString();
      // The URL names the revision, so a file that is here already is the right one.
      const extension = request.kind === "font" ? request.format : request.mimeType.split("/")[1];
      const name = bytesToHex(sha256(new TextEncoder().encode(`${url}:${revision}`)));
      const file = new File(Paths.cache, `theme-${name}.${extension}`);
      if (!file.exists) {
        const partial = `${file.uri}.${Date.now()}.part`;
        const result = await FileSystem.downloadAsync(url, partial, {
          headers: {
            ...serverHeadersForUrl(url, server.baseUrl, server.headers),
            Authorization: `Bearer ${token}`,
          },
        });
        if (result.status !== 200 || token !== getToken()) {
          await FileSystem.deleteAsync(partial, { idempotent: true });
          if (token !== getToken()) throw new Error("Signed out while loading the theme");
          throw new Error(`Theme file answered ${result.status}`);
        }
        await FileSystem.moveAsync({ from: partial, to: file.uri });
      }
      if (request.kind === "asset") return { uri: file.uri };
      const identity = bytesToHex(sha256(await file.bytes()));
      // A damaged file is fetched again next time.
      if (identity !== request.expectedIdentity) file.delete();
      return { uri: file.uri, identity };
    },
    async loadFonts(fonts) {
      await Font.loadAsync(Object.fromEntries(fonts.map(({ family, uri }) => [family, { uri }])));
    },
  };
}
