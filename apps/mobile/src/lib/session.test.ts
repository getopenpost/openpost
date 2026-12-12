import { describe, expect, test } from "bun:test";
import { createRequire } from "node:module";
import {
  appBootstrapQueryOptions,
  openPostBootstrapQueryKeys,
  type AppBootstrap,
} from "@openpost/query-catalog";
import { QueryClient, QueryObserver } from "@tanstack/react-query";

import { synchronizeSession, type SessionSynchronizer } from "./session";
import { bootstrap as authenticatedBootstrap } from "../../tests/fixtures/bootstrap";
import {
  mockSecureStore,
  SERVER_KEY,
  TOKEN_KEY,
  WORKSPACE_KEY,
} from "../../tests/fixtures/secure-store";

const { values: storedIdentity, pause } = mockSecureStore();

const { getServer, setServer } = await import("./server");
const { getToken, getWorkspaceId, loadToken, loadWorkspaceId } = await import("./api/token-store");
const {
  apiRequestIdentityIsCurrent,
  captureApiRequestIdentity,
  clearTokenForIdentity,
  commitTokenForIdentity,
  commitWorkspaceIdForIdentity,
} = await import("./api/client");

describe("authenticated session bootstrap", () => {
  test("starts with a native abort signal without throwIfAborted", async () => {
    const queryClient = new QueryClient();
    const state = synchronizer(queryClient, { bootstrap: bootstrap() });
    // Load the same AbortController dependency as React Native's setUpXHR.
    const nativeRequire = createRequire(import.meta.resolve("react-native/package.json"));
    const NativeAbortController = nativeRequire("abort-controller").AbortController;
    const controller = new NativeAbortController();
    try {
      await expect(
        synchronizeSession(state.dependencies, controller.signal),
      ).resolves.toMatchObject({
        signedIn: true,
      });
    } finally {
      queryClient.clear();
    }
  });

  test("reuses a fresh bootstrap result for the same session and preference", async () => {
    const queryClient = new QueryClient();
    const state = synchronizer(queryClient, { bootstrap: bootstrap() });

    await synchronizeSession(state.dependencies, new AbortController().signal);
    await synchronizeSession(state.dependencies, new AbortController().signal);

    expect(state.bootstrapCalls).toBe(1);
    queryClient.clear();
  });

  test("keeps a shared bootstrap request alive when one synchronization caller aborts", async () => {
    const queryClient = new QueryClient();
    const result = bootstrap();
    const requestStarted = Promise.withResolvers<void>();
    const releaseRequest = Promise.withResolvers<AppBootstrap>();
    let requestCount = 0;
    const readAppBootstrap = async () => {
      requestCount += 1;
      requestStarted.resolve();
      return releaseRequest.promise;
    };
    const state = synchronizer(queryClient, { bootstrap: result });
    state.dependencies.readAppBootstrap = readAppBootstrap;
    const observer = new QueryObserver(
      queryClient,
      appBootstrapQueryOptions(
        { getAppBootstrap: readAppBootstrap },
        state.dependencies.getWorkspaceId(),
      ),
    );
    const unsubscribe = observer.subscribe(() => undefined);
    await requestStarted.promise;
    const controller = new AbortController();
    const synchronization = synchronizeSession(state.dependencies, controller.signal);

    controller.abort();
    await Promise.resolve();
    releaseRequest.resolve(result);

    await expect(synchronization).rejects.toMatchObject({ name: "AbortError" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(requestCount).toBe(1);
    expect(observer.getCurrentResult().data).toEqual(result);
    unsubscribe();
    queryClient.clear();
  });

  test("persists and seeds only the server-confirmed Workspace", async () => {
    const queryClient = new QueryClient();
    const state = synchronizer(queryClient, {
      bootstrap: bootstrap(),
      storedWorkspaceId: "workspace-outside-list",
    });

    const session = await synchronizeSession(state.dependencies, new AbortController().signal);

    expect(session).toEqual({
      serverReady: true,
      signedIn: true,
      workspaceId: "workspace-1",
    });
    expect(state.savedWorkspaceIds).toEqual(["workspace-1"]);
    expect(state.clearTokenCalls).toBe(0);
    expect(
      queryClient.getQueryData<AppBootstrap["workspaces"]>(openPostBootstrapQueryKeys.workspaces()),
    ).toEqual(bootstrap().workspaces);
    expect(
      queryClient.getQueryData<AppBootstrap["selected_workspace_settings"]>(
        openPostBootstrapQueryKeys.workspaceSettings("workspace-1"),
      ),
    ).toEqual(bootstrap().selected_workspace_settings);
    queryClient.clear();
  });

  test("clears auth only for an explicit anonymous result", async () => {
    const queryClient = new QueryClient();
    const state = synchronizer(queryClient, {
      bootstrap: { ...bootstrap(null), authenticated: false },
    });

    const session = await synchronizeSession(state.dependencies, new AbortController().signal);

    expect(state.clearTokenCalls).toBe(1);
    expect(state.clearWorkspaceCalls).toBe(0);
    expect(session).toEqual({ serverReady: true, signedIn: false, workspaceId: null });
    queryClient.clear();
  });

  test("preserves auth for zero Workspaces and SSO-blocked settings", async () => {
    const queryClient = new QueryClient();
    const empty = synchronizer(queryClient, {
      bootstrap: bootstrap(null),
    });

    const emptySession = await synchronizeSession(empty.dependencies, new AbortController().signal);
    expect(empty.clearWorkspaceCalls).toBe(1);
    expect(empty.clearTokenCalls).toBe(0);
    expect(emptySession.signedIn).toBe(true);
    expect(emptySession.workspaceId).toBeNull();

    const blocked = synchronizer(new QueryClient(), {
      bootstrap: { ...bootstrap(), selected_workspace_settings: null },
    });
    const blockedSession = await synchronizeSession(
      blocked.dependencies,
      new AbortController().signal,
    );
    expect(blocked.clearTokenCalls).toBe(0);
    expect(blockedSession.workspaceId).toBe("workspace-1");
    queryClient.clear();
  });

  test("rejects a selected Workspace that is absent from the server response", async () => {
    const queryClient = new QueryClient();
    const state = synchronizer(queryClient, {
      bootstrap: { ...bootstrap(), selected_workspace_id: "workspace-outside-list" },
    });

    const session = await synchronizeSession(state.dependencies, new AbortController().signal);

    expect(state.savedWorkspaceIds).toEqual([]);
    expect(state.clearWorkspaceCalls).toBe(1);
    expect(state.clearTokenCalls).toBe(0);
    expect(session.workspaceId).toBeNull();
    queryClient.clear();
  });

  test("does not persist or seed a response after the session identity changes", async () => {
    const queryClient = new QueryClient();
    const state = synchronizer(queryClient, { bootstrap: bootstrap() });
    state.dependencies.readAppBootstrap = async () => {
      state.token = "replacement-token";
      return bootstrap();
    };

    await expect(
      synchronizeSession(state.dependencies, new AbortController().signal),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(state.savedWorkspaceIds).toEqual([]);
    expect(queryClient.getQueryData(openPostBootstrapQueryKeys.workspaces())).toBeUndefined();
    queryClient.clear();
  });

  test("does not persist or seed a session captured during a pending server change", async () => {
    await setServer("https://pending-session-old.example.com");
    await hydrateStoredIdentity("token-old", "workspace-old");
    const serverPause = pause({ kind: "set", key: SERVER_KEY });
    const serverTransition = setServer("https://pending-session-new.example.com");
    await serverPause.started;
    const client = new QueryClient();

    const synchronizationOutcome = await synchronizeSession(
      actualSynchronizer(client, bootstrap("workspace-new")),
      new AbortController().signal,
    ).then(
      () => "ready",
      (cause: unknown) => (cause instanceof Error ? cause.name : "unknown-error"),
    );
    serverPause.release();
    await serverTransition;

    expect(synchronizationOutcome).toBe("AbortError");
    expect(storedIdentity.has(WORKSPACE_KEY)).toBe(false);
    expect(getWorkspaceId()).toBeNull();
    expect(client.getQueryData(openPostBootstrapQueryKeys.workspaces())).toBeUndefined();
    client.clear();
  });

  test("does not clear a newer token when an old bootstrap reports anonymous", async () => {
    await setServer("https://anonymous-bootstrap.example.com");
    await hydrateStoredIdentity("token-old", "workspace-old");
    const bootstrapStarted = Promise.withResolvers<void>();
    const releaseBootstrap = Promise.withResolvers<AppBootstrap>();
    const client = new QueryClient();
    const synchronization = synchronizeSession(
      {
        ...actualSynchronizer(client, bootstrap(null)),
        readAppBootstrap: async () => {
          bootstrapStarted.resolve();
          return releaseBootstrap.promise;
        },
      },
      new AbortController().signal,
    );
    await bootstrapStarted.promise;
    const tokenWritePause = pause({ kind: "set", key: TOKEN_KEY });
    const newerLogin = commitTokenForIdentity("token-new", captureApiRequestIdentity());
    await tokenWritePause.started;
    releaseBootstrap.resolve({ ...bootstrap(null), authenticated: false });
    tokenWritePause.release();

    expect(await newerLogin).toBe(true);
    await expect(synchronization).rejects.toMatchObject({ name: "AbortError" });
    expect(getToken()).toBe("token-new");
    expect(storedIdentity.get(TOKEN_KEY)).toBe("token-new");
    expect(client.getQueryData(openPostBootstrapQueryKeys.workspaces())).toBeUndefined();
    client.clear();
  });

  test("does not seed or overwrite a Workspace while a newer selection is pending", async () => {
    await setServer("https://workspace-pending-bootstrap.example.com");
    await hydrateStoredIdentity("token-old", "workspace-old");
    const selectionPause = pause({ kind: "set", key: WORKSPACE_KEY });
    const selecting = commitWorkspaceIdForIdentity("workspace-new", captureApiRequestIdentity());
    await selectionPause.started;
    const client = new QueryClient();

    const synchronization = synchronizeSession(
      actualSynchronizer(client, bootstrap("workspace-old")),
      new AbortController().signal,
    );
    selectionPause.release();

    await expect(synchronization).rejects.toMatchObject({ name: "AbortError" });
    expect(await selecting).toBe(true);
    expect(storedIdentity.get(WORKSPACE_KEY)).toBe("workspace-new");
    expect(getWorkspaceId()).toBe("workspace-new");
    expect(client.getQueryData(openPostBootstrapQueryKeys.workspaces())).toBeUndefined();
    client.clear();
  });

  for (const scenario of [
    { name: "overwrite", operation: "set" as const, selectedWorkspaceId: "workspace-new" },
    { name: "clear", operation: "delete" as const, selectedWorkspaceId: null },
  ]) {
    for (const change of ["server", "token"] as const) {
      test(`does not ${scenario.name} the Workspace after a ${change} change queues mid-write`, async () => {
        await setServer(`https://${change}-bootstrap.example.com`);
        await hydrateStoredIdentity("token-old", "workspace-old");
        const paused = pause({ kind: scenario.operation, key: WORKSPACE_KEY });
        const client = new QueryClient();
        const synchronization = synchronizeSession(
          actualSynchronizer(client, bootstrap(scenario.selectedWorkspaceId)),
          new AbortController().signal,
        );

        await paused.started;
        const transition =
          change === "server"
            ? setServer("https://new-bootstrap.example.com")
            : commitTokenForIdentity("token-new", captureApiRequestIdentity());
        paused.release();

        await expect(synchronization).rejects.toMatchObject({ name: "AbortError" });
        const result = await transition;
        if (change === "token") expect(result).toBe(true);
        expect(storedIdentity.has(WORKSPACE_KEY)).toBe(false);
        expect(getWorkspaceId()).toBeNull();
        expect(client.getQueryData(openPostBootstrapQueryKeys.workspaces())).toBeUndefined();
        client.clear();
      });
    }
  }
});

function synchronizer(
  queryClient: QueryClient,
  {
    bootstrap: result,
    storedWorkspaceId = "workspace-1",
  }: { bootstrap: AppBootstrap; storedWorkspaceId?: string },
) {
  let workspaceId: string | null = storedWorkspaceId;
  const savedWorkspaceIds: string[] = [];
  const state = {
    token: "token-1" as string | null,
    bootstrapCalls: 0,
    clearTokenCalls: 0,
    clearWorkspaceCalls: 0,
    savedWorkspaceIds,
    dependencies: {} as SessionSynchronizer,
  };
  state.dependencies = {
    queryClient,
    getServer: () => ({ baseUrl: "https://app.openpo.st", isHosted: true, headers: [] }),
    getToken: () => state.token,
    getWorkspaceId: () => workspaceId,
    captureIdentity: () => ({
      serverBaseUrl: "https://app.openpo.st",
      serverMutationRevision: 0,
      serverMutationPendingAtCapture: false,
      token: state.token,
      tokenMutationRevision: 0,
      tokenMutationPendingAtCapture: false,
      workspaceId,
      workspaceMutationRevision: 0,
      workspaceMutationPendingAtCapture: false,
    }),
    identityIsCurrent: (identity) =>
      identity.serverBaseUrl === "https://app.openpo.st" && identity.token === state.token,
    commitWorkspaceId: async (nextWorkspaceId) => {
      if (nextWorkspaceId) savedWorkspaceIds.push(nextWorkspaceId);
      else state.clearWorkspaceCalls += 1;
      workspaceId = nextWorkspaceId;
      return true;
    },
    clearToken: async () => {
      state.clearTokenCalls += 1;
      state.token = null;
      workspaceId = null;
      return true;
    },
    readAppBootstrap: async () => {
      state.bootstrapCalls += 1;
      return result;
    },
  };
  return state;
}

function bootstrap(workspaceId: string | null = "workspace-1"): AppBootstrap {
  if (workspaceId === null) {
    return {
      authenticated: true,
      selected_workspace_id: null,
      selected_workspace_settings: null,
      user: null,
      workspaces: [],
    };
  }
  return { ...authenticatedBootstrap(workspaceId), user: null };
}

function actualSynchronizer(queryClient: QueryClient, result: AppBootstrap): SessionSynchronizer {
  return {
    queryClient,
    getServer,
    getToken,
    getWorkspaceId,
    captureIdentity: captureApiRequestIdentity,
    identityIsCurrent: apiRequestIdentityIsCurrent,
    commitWorkspaceId: commitWorkspaceIdForIdentity,
    clearToken: clearTokenForIdentity,
    readAppBootstrap: async () => result,
  };
}

async function hydrateStoredIdentity(token: string, workspaceId: string): Promise<void> {
  storedIdentity.set(TOKEN_KEY, token);
  storedIdentity.set(WORKSPACE_KEY, workspaceId);
  await loadToken();
  await loadWorkspaceId();
}
