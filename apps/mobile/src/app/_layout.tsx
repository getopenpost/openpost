import { throwIfAborted } from "@openpost/query-catalog";
import {
  ErrorBoundary as ExpoErrorBoundary,
  type ErrorBoundaryProps,
  DarkTheme,
  DefaultTheme,
  Stack,
  ThemeProvider,
  useSegments,
} from "expo-router";
import { QueryClientProvider } from "@tanstack/react-query";
import { BottomSheetProvider } from "@swmansion/react-native-bottom-sheet";
import { ShareIntentProvider } from "expo-share-intent";
import { useCalendars } from "expo-localization";
import { StatusBar } from "expo-status-bar";
import * as Application from "expo-application";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { queryClient } from "@/lib/query-client";
import { nativeTelemetry } from "@/lib/telemetry";
import { useReduceMotion } from "@/components/use-reduce-motion";
import { NativeTelemetryRuntime } from "@/components/native-telemetry-runtime";
import { configureNativeQueryLifecycle } from "@/lib/query-lifecycle";
import { getQueryActorRevision, subscribeQueryActor } from "@/lib/query-session";
import { getServer, loadServer, subscribeServer } from "@/lib/server";
import {
  getToken,
  getWorkspaceId,
  loadToken,
  loadWorkspaceId,
  subscribeToken,
  subscribeWorkspaceId,
} from "@/lib/api/token-store";
import {
  apiRequestIdentityIsCurrent,
  captureApiRequestIdentity,
  clearTokenForIdentity,
  commitWorkspaceIdForIdentity,
  registerUnauthorizedDeviceDataPurge,
} from "@/lib/api/client";
import { followPhoneClock } from "@/lib/format";
import { readAppBootstrap } from "@/lib/app-bootstrap";
import { registerSignedOutDeviceDataPurge } from "@/lib/auth";
import { LaunchSessionProvider, type LaunchSessionState } from "@/lib/launch-session";
import { currentSessionState, loadSessionState, synchronizeSession } from "@/lib/session";
import {
  forgetStartAnswers,
  rememberStartAnswers,
  restoreStartAnswers,
  type StartIdentity,
} from "@/lib/start-answers";
import { purgeKeptEdits } from "@/lib/composer/kept-edits";
import { purgeInboxDeviceData } from "@/lib/inbox/storage";
import { holdSplash, useRevealApp } from "@/lib/splash";
import { purgeVideoProjectDeviceData } from "@/lib/video-projects";
import {
  bindNativeThemeSession,
  getNativeThemeActivation,
  getThemePreference,
  isNativeThemeSessionCurrent,
  loadThemePreference,
  NativeThemeRuntime,
  navigationColorsFor,
  subscribeNativeThemeActivation,
  subscribeThemePreference,
  useNativeTheme,
} from "@/theme";

export function ErrorBoundary(props: ErrorBoundaryProps) {
  useEffect(() => {
    nativeTelemetry.exception(props.error, "/");
  }, [props.error]);
  return <ExpoErrorBoundary {...props} />;
}

holdSplash();
const purgeDeviceData = async () => {
  await Promise.all([
    purgeVideoProjectDeviceData(),
    purgeInboxDeviceData(),
    purgeKeptEdits(),
    forgetStartAnswers(),
  ]);
};
registerSignedOutDeviceDataPurge(purgeDeviceData);
registerUnauthorizedDeviceDataPurge(purgeDeviceData);
configureNativeQueryLifecycle();

const CONFIRM_RETRY_MS = 10_000;
const REMEMBER_AFTER_MS = 3_000;

function startIdentity(): StartIdentity {
  return {
    version: `${Application.nativeApplicationVersion}+${Application.nativeBuildVersion}`,
    serverBaseUrl: getServer()?.baseUrl ?? null,
    token: getToken(),
    workspaceId: getWorkspaceId(),
  };
}

function confirmSession(signal: AbortSignal) {
  return synchronizeSession(
    {
      queryClient,
      getServer,
      getToken,
      getWorkspaceId,
      captureIdentity: captureApiRequestIdentity,
      identityIsCurrent: apiRequestIdentityIsCurrent,
      commitWorkspaceId: commitWorkspaceIdForIdentity,
      clearToken: clearTokenForIdentity,
      readAppBootstrap,
    },
    signal,
  );
}

function useSessionReady() {
  const server = useSyncExternalStore(subscribeServer, getServer);
  const token = useSyncExternalStore(subscribeToken, getToken);
  const identity = `${server?.baseUrl ?? ""}\u0000${token ?? ""}`;
  const [result, setResult] = useState<{
    identity: string;
    state: LaunchSessionState;
  }>(() => ({
    identity,
    state: { status: "loading" },
  }));
  const [reloadRevision, setReloadRevision] = useState(0);
  const [hydrated, setHydrated] = useState(false);
  const hydration = useRef<Promise<unknown> | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    hydration.current ??= Promise.all([
      loadSessionState({
        loadServer,
        loadToken,
        loadWorkspaceId,
        getServer,
        getToken,
        getWorkspaceId,
      }),
      loadThemePreference(),
    ]);
    const { signal } = controller;
    const start = async () => {
      await hydration.current;
      throwIfAborted(signal);
      setHydrated(true);
      const opened = await restoreStartAnswers(queryClient, startIdentity(), () => !signal.aborted);
      throwIfAborted(signal);
      // Show last time's workspace now; the server still decides whether the session holds.
      if (opened) {
        setResult({
          identity,
          state: {
            status: "ready",
            session: currentSessionState({ getServer, getToken, getWorkspaceId }),
          },
        });
      }
      for (;;) {
        try {
          const session = await confirmSession(signal);
          if (!signal.aborted) setResult({ identity, state: { status: "ready", session } });
          return;
        } catch (cause) {
          if (signal.aborted) return;
          if (!opened) throw cause;
          await new Promise((resolve) => setTimeout(resolve, CONFIRM_RETRY_MS));
          if (signal.aborted) return;
        }
      }
    };
    start().catch((cause: unknown) => {
      if (signal.aborted) return;
      setResult({
        identity,
        state: {
          status: "error",
          error: cause instanceof Error ? cause : new Error("Could not start OpenPost"),
        },
      });
    });
    return () => controller.abort();
  }, [identity, reloadRevision]);

  useEffect(() => {
    const remember = () => void rememberStartAnswers(queryClient, startIdentity());
    const timer = setTimeout(remember, REMEMBER_AFTER_MS);
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") remember();
    });
    return () => {
      clearTimeout(timer);
      subscription.remove();
    };
  }, [identity]);

  const reload = useCallback(() => {
    setResult({ identity, state: { status: "loading" } });
    if (result.state.status === "error") {
      hydration.current = Promise.all([
        loadSessionState({
          loadServer,
          loadToken,
          loadWorkspaceId,
          getServer,
          getToken,
          getWorkspaceId,
        }),
        loadThemePreference(),
      ]);
    }
    setReloadRevision((revision) => revision + 1);
  }, [identity, result.state.status]);

  const state = result.identity === identity ? result.state : { status: "loading" as const };
  return { state, reload, hydrated };
}

export default function RootLayout() {
  const launch = useSessionReady();
  const [calendar] = useCalendars();
  followPhoneClock(calendar.uses24hourClock);
  const workspaceId = useSyncExternalStore(subscribeWorkspaceId, getWorkspaceId);
  const preference = useSyncExternalStore(subscribeThemePreference, getThemePreference);
  const activation = useSyncExternalStore(subscribeNativeThemeActivation, getNativeThemeActivation);
  const server = useSyncExternalStore(subscribeServer, getServer);
  const token = useSyncExternalStore(subscribeToken, getToken);
  const signedIn = Boolean(server && token);
  const sessionIdentity = `${server?.baseUrl ?? ""}\u0000${token ?? ""}`;
  const activationMatchesSession = isNativeThemeSessionCurrent(sessionIdentity);
  // QueryClient.clear() does not reset a mounted observer's last result.
  // Remount routes when the server or actor changes. Workspace data stays
  // mounted behind Workspace-partitioned query keys.
  const queryActorRevision = useSyncExternalStore(subscribeQueryActor, getQueryActorRevision);

  useEffect(() => {
    if (!launch.hydrated) return;
    if (!isNativeThemeSessionCurrent(sessionIdentity)) {
      bindNativeThemeSession(sessionIdentity);
    }
  }, [launch.hydrated, sessionIdentity]);

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <QueryClientProvider client={queryClient}>
          <NativeTelemetryRuntime
            ready={launch.hydrated && (!token || launch.state.status === "ready")}
          />
          <NativeThemeRuntime
            contract={signedIn && activationMatchesSession ? activation.contract : null}
            preference={preference}
            stagedResources={signedIn && activationMatchesSession ? activation.resources : null}
            workspaceId={signedIn ? workspaceId : null}
          >
            <LaunchSessionProvider
              key={queryActorRevision}
              value={{ state: launch.state, reload: launch.reload }}
            >
              <KeyboardProvider
                navigationBarTranslucent
                preload={false}
                preserveEdgeToEdge
                statusBarTranslucent
              >
                <BottomSheetProvider>
                  <ShareIntentProvider>
                    <ThemedApplication hydrated={launch.hydrated} />
                  </ShareIntentProvider>
                </BottomSheetProvider>
              </KeyboardProvider>
            </LaunchSessionProvider>
          </NativeThemeRuntime>
        </QueryClientProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

function ThemedApplication({ hydrated }: { hydrated: boolean }) {
  // The gate at "/" only decides where to go; it reveals itself when it has to explain a problem.
  const atGate = useSegments()[0] === undefined;
  useRevealApp(hydrated && !atGate);
  const reduceMotion = useReduceMotion();
  const theme = useNativeTheme();
  const server = useSyncExternalStore(subscribeServer, getServer);
  const token = useSyncExternalStore(subscribeToken, getToken);
  const signedIn = Boolean(server && token);

  const navigationTheme = useMemo(() => {
    const baseTheme = theme.effectiveScheme === "dark" ? DarkTheme : DefaultTheme;
    return Object.freeze({
      ...baseTheme,
      colors: Object.freeze({
        ...baseTheme.colors,
        ...navigationColorsFor(theme),
      }),
    });
  }, [theme]);

  return (
    <ThemeProvider value={navigationTheme}>
      <StatusBar style={theme.effectiveScheme === "dark" ? "light" : "dark"} />
      <Stack
        screenOptions={{
          ...(reduceMotion && { animation: "none" }),
          // The title sits on the canvas, and the arrow needs no word beside it.
          headerBackButtonDisplayMode: "minimal",
          headerShadowVisible: false,
          headerStyle: { backgroundColor: theme.manifest.colors.background },
        }}
      >
        <Stack.Screen name="index" options={{ headerShown: false }} />
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="analytics" options={{ title: "Analytics" }} />
        <Stack.Screen name="links/index" options={{ title: "Links" }} />
        <Stack.Screen name="links/[id]" options={{ title: "Link" }} />
        <Stack.Screen name="media" options={{ title: "Media" }} />
        <Stack.Screen name="appearance" options={{ title: "Appearance" }} />
        <Stack.Screen name="scratchpad" options={{ title: "Ideas" }} />
        <Stack.Screen name="ideate" options={{ title: "Write with AI" }} />
        <Stack.Screen
          name="onboarding/server"
          options={{
            headerShown: !signedIn,
            title: "Server",
          }}
        />
        <Stack.Screen name="onboarding/login" options={{ headerShown: false }} />
        <Stack.Screen name="onboarding/pair" options={{ headerShown: false }} />
        <Stack.Screen name="onboarding/workspace" options={{ headerShown: false }} />
        <Stack.Screen name="onboarding/destination" options={{ headerShown: false }} />
        <Stack.Screen
          name="publications/[id]/edit"
          options={{
            presentation: "modal",
            title: "Edit post",
            headerShown: false,
          }}
        />
        <Stack.Screen name="publications/[id]" options={{ title: "Post" }} />
      </Stack>
    </ThemeProvider>
  );
}
