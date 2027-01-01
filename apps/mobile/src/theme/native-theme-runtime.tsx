import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type PropsWithChildren,
} from "react";
import { Appearance, useColorScheme } from "react-native";

import type {
  NativeResolvedThemeContract,
  NativeStagedThemeResources,
  NativeThemePreference,
  NativeThemeScheme,
  NativeThemeSnapshot,
} from "./contract";
import {
  activateNativeThemeSnapshotIcons,
  createNativeThemeIconStager,
  isNativeThemeIconPackLoaded,
  type NativeThemeIconStager,
} from "./icons";
import { resolveNativeTheme, resolveNativeThemeFallback } from "./runtime";

const DEFAULT_THEME = resolveNativeTheme({
  contract: null,
  preference: "system",
  systemScheme: "light",
  workspaceId: null,
});

const NativeThemeContext = createContext<NativeThemeSnapshot>(DEFAULT_THEME);

/**
 * Pure rendering boundary for the native app. `lib/workspace-theme.tsx` reads the
 * workspace's theme and passes it here; without one the app draws the default theme.
 */
export function NativeThemeRuntime({
  children,
  contract = null,
  preference = "system",
  stagedResources = null,
  systemScheme: systemSchemeOverride,
  workspaceId,
}: PropsWithChildren<{
  contract?: NativeResolvedThemeContract | null;
  preference?: NativeThemePreference;
  stagedResources?: NativeStagedThemeResources | null;
  systemScheme?: NativeThemeScheme | null;
  workspaceId: string | null;
}>) {
  const detectedScheme = useColorScheme();
  // The tab bar, keyboard and system dialogs draw themselves, so iOS has to know the choice.
  useEffect(() => {
    Appearance.setColorScheme(preference === "system" ? "unspecified" : preference);
  }, [preference]);
  const systemScheme =
    systemSchemeOverride ??
    (detectedScheme === "dark" ? "dark" : detectedScheme === "light" ? "light" : null);
  const requestedSnapshot = useMemo(
    () =>
      resolveNativeTheme({
        contract,
        preference,
        stagedResources,
        systemScheme,
        workspaceId,
      }),
    [contract, preference, stagedResources, systemScheme, workspaceId],
  );
  const [stager] = useState<NativeThemeIconStager>(createNativeThemeIconStager);
  const [activeSnapshot, setActiveSnapshot] = useState(() =>
    isNativeThemeIconPackLoaded(requestedSnapshot.manifest.iconography.packId)
      ? requestedSnapshot
      : iconFallbackFor(requestedSnapshot),
  );

  useEffect(() => {
    let current = true;
    void activateNativeThemeSnapshotIcons({
      fallback: () => iconFallbackFor(requestedSnapshot),
      isCurrent: () => current,
      publish: setActiveSnapshot,
      snapshot: requestedSnapshot,
      stager,
    });
    return () => {
      current = false;
    };
  }, [requestedSnapshot, stager]);

  const snapshot = isNativeThemeIconPackLoaded(requestedSnapshot.manifest.iconography.packId)
    ? requestedSnapshot
    : activeSnapshot;

  return <NativeThemeContext.Provider value={snapshot}>{children}</NativeThemeContext.Provider>;
}

export function useNativeTheme(): NativeThemeSnapshot {
  return useContext(NativeThemeContext);
}

function iconFallbackFor(snapshot: NativeThemeSnapshot): NativeThemeSnapshot {
  return resolveNativeThemeFallback({
    effectiveScheme: snapshot.effectiveScheme,
    preference: snapshot.preference,
    reason: "icons-unavailable",
    workspaceId: snapshot.workspaceId,
  });
}
