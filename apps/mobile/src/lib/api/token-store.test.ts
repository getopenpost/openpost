import { beforeEach, describe, expect, test } from "bun:test";

import {
  mockSecureStore,
  TOKEN_KEY,
  WORKSPACE_KEY,
  TRANSACTION_KEY,
} from "../../../tests/fixtures/secure-store";

const { values, secureStore, pause, failWrite } = mockSecureStore();

const { setServer } = await import("../server");
const { createIdentityStore } = await import("../identity-store");
const {
  commitTokenIfCurrent,
  getPendingTokenMutationCount,
  getToken,
  getTokenMutationRevision,
  getWorkspaceId,
  loadToken,
  loadWorkspaceId,
  subscribeToken,
  subscribeWorkspaceId,
} = await import("./token-store");
const {
  captureApiRequestIdentity,
  clearTokenForIdentity,
  commitTokenForIdentity,
  commitWorkspaceIdForIdentity,
} = await import("./client");

describe("token and Workspace persistence", () => {
  beforeEach(async () => {
    values.clear();
    await loadToken();
    await loadWorkspaceId();
    await setServer("https://identity.example.com");
  });

  test("publishes token changes only after both keys are durable", async () => {
    const tokenSnapshots: (string | null)[] = [];
    const tokenPendingSnapshots: number[] = [];
    const workspaceSnapshots: (string | null)[] = [];
    const unsubscribeToken = subscribeToken(() => {
      tokenSnapshots.push(getToken());
      tokenPendingSnapshots.push(getPendingTokenMutationCount());
    });
    const unsubscribeWorkspace = subscribeWorkspaceId(() =>
      workspaceSnapshots.push(getWorkspaceId()),
    );

    try {
      expect(await commitTokenForIdentity("token-1", captureApiRequestIdentity())).toBe(true);
      expect(values.get(TOKEN_KEY)).toBe("token-1");
      expect(getToken()).toBe("token-1");
      expect(tokenSnapshots).toEqual(["token-1"]);
      expect(tokenPendingSnapshots).toEqual([0]);
      expect(workspaceSnapshots).toEqual([null]);

      expect(await clearTokenForIdentity(captureApiRequestIdentity())).toBe(true);
      expect(values.has(TOKEN_KEY)).toBe(false);
      expect(getToken()).toBeNull();
      expect(tokenSnapshots).toEqual(["token-1", null]);
      expect(tokenPendingSnapshots).toEqual([0, 0]);
    } finally {
      unsubscribeToken();
      unsubscribeWorkspace();
    }
  });

  test("repairs the token when clearing the Workspace key fails", async () => {
    await hydrate("token-old", "workspace-old");
    failWrite({ kind: "delete", key: WORKSPACE_KEY });

    await expect(commitTokenForIdentity("token-new", captureApiRequestIdentity())).rejects.toThrow(
      "SecureStore write failed",
    );

    expect(values.get(TOKEN_KEY)).toBe("token-old");
    expect(values.get(WORKSPACE_KEY)).toBe("workspace-old");
    expect(getToken()).toBe("token-old");
    expect(getWorkspaceId()).toBe("workspace-old");
  });

  test("does not write identity keys when the session marker cannot become durable", async () => {
    await hydrate("token-old", "workspace-old");
    failWrite({ kind: "set", key: TRANSACTION_KEY, value: "session" });

    await expect(commitTokenForIdentity("token-new", captureApiRequestIdentity())).rejects.toThrow(
      "SecureStore write failed",
    );

    expect(values.get(TOKEN_KEY)).toBe("token-old");
    expect(values.get(WORKSPACE_KEY)).toBe("workspace-old");
    expect(values.has(TRANSACTION_KEY)).toBe(false);
  });

  test("does not restore quarantined session residue when a retry cannot clean it", async () => {
    values.set(TOKEN_KEY, "token-residue");
    values.set(WORKSPACE_KEY, "workspace-residue");
    values.set(TRANSACTION_KEY, "session");
    failWrite({ kind: "delete", key: TOKEN_KEY });

    expect(await commitTokenForIdentity("token-retry", captureApiRequestIdentity())).toBe(false);

    expect(values.get(TOKEN_KEY)).toBe("token-residue");
    expect(values.has(WORKSPACE_KEY)).toBe(false);
    expect(values.get(TRANSACTION_KEY)).toBe("session");
    expect(getToken()).toBeNull();
    expect(getWorkspaceId()).toBeNull();
    await expectFreshRestartHydration(null, null);
    expect(values.has(TOKEN_KEY)).toBe(false);
    expect(values.has(TRANSACTION_KEY)).toBe(false);
  });

  test("invalidates a token commit queued while startup discovers a marked session", async () => {
    values.set(TOKEN_KEY, "token-residue");
    values.set(WORKSPACE_KEY, "workspace-residue");
    values.set(TRANSACTION_KEY, "session");
    const paused = pause({ kind: "get", key: TRANSACTION_KEY, value: "session" });

    const loading = loadToken();
    await paused.started;
    const committing = commitTokenForIdentity("token-retry", captureApiRequestIdentity());
    paused.release();

    expect(await loading).toBeNull();
    expect(await committing).toBe(false);
    expect(values.has(TOKEN_KEY)).toBe(false);
    expect(values.has(WORKSPACE_KEY)).toBe(false);
    expect(values.has(TRANSACTION_KEY)).toBe(false);
  });

  test("clears the Workspace before a replacement token can become durable", async () => {
    await hydrate("token-old", "workspace-old");
    const paused = pause({ kind: "set", key: TOKEN_KEY, value: "token-new" });

    const committing = commitTokenForIdentity("token-new", captureApiRequestIdentity());
    await paused.started;

    expect(values.get(TOKEN_KEY)).toBe("token-old");
    expect(values.has(WORKSPACE_KEY)).toBe(false);
    expect(values.get(TRANSACTION_KEY)).toBe("session");
    paused.release();

    expect(await committing).toBe(true);
    expect(values.get(TOKEN_KEY)).toBe("token-new");
    expect(values.has(WORKSPACE_KEY)).toBe(false);
    expect(values.has(TRANSACTION_KEY)).toBe(false);
  });

  test("keeps the session marker until a replacement token is ready to publish", async () => {
    await hydrate("token-old", "workspace-old");
    const paused = pause({ kind: "delete", key: TRANSACTION_KEY });

    const committing = commitTokenForIdentity("token-new", captureApiRequestIdentity());
    await paused.started;

    expect(values.get(TOKEN_KEY)).toBe("token-new");
    expect(values.has(WORKSPACE_KEY)).toBe(false);
    expect(values.get(TRANSACTION_KEY)).toBe("session");
    expect(getToken()).toBe("token-old");
    paused.release();

    expect(await committing).toBe(true);
    expect(values.has(TRANSACTION_KEY)).toBe(false);
    expect(getToken()).toBe("token-new");
  });

  test("does not publish or restore a token across a server intent during marker deletion", async () => {
    await hydrate("token-old", "workspace-old");
    const paused = pause({ kind: "delete", key: TRANSACTION_KEY });

    const committing = commitTokenForIdentity("token-stale", captureApiRequestIdentity());
    await paused.started;
    const changingServer = setServer("https://replacement-during-token-marker.example.com");
    paused.release();

    expect(await committing).toBe(false);
    await changingServer;
    expect(values.get("openpost.server.baseUrl")).toBe(
      "https://replacement-during-token-marker.example.com",
    );
    expect(values.has(TOKEN_KEY)).toBe(false);
    expect(values.has(WORKSPACE_KEY)).toBe(false);
    expect(values.has(TRANSACTION_KEY)).toBe(false);
    expect(getToken()).toBeNull();
    expect(getWorkspaceId()).toBeNull();
  });

  test("fails closed when the committed session marker cannot be cleared", async () => {
    await hydrate("token-old", "workspace-old");
    failWrite({ kind: "delete", key: TRANSACTION_KEY });

    await expect(commitTokenForIdentity("token-new", captureApiRequestIdentity())).rejects.toThrow(
      "SecureStore write failed",
    );

    expect(values.has(TOKEN_KEY)).toBe(false);
    expect(values.has(WORKSPACE_KEY)).toBe(false);
    expect(getToken()).toBeNull();
    expect(getWorkspaceId()).toBeNull();
    await expectFreshRestartHydration(null, null);
  });

  test("keeps the session marker through a superseded token rollback", async () => {
    await hydrate("token-old", "workspace-old");
    const tokenPause = pause({ kind: "set", key: TOKEN_KEY, value: "token-stale" });

    let identityIsCurrent = true;
    const staleCommit = commitTokenIfCurrent(
      "token-stale",
      "token-old",
      getTokenMutationRevision(),
      () => identityIsCurrent,
    );
    await tokenPause.started;
    identityIsCurrent = false;
    const workspaceRestorePause = pause({
      kind: "set",
      key: WORKSPACE_KEY,
      value: "workspace-old",
    });
    tokenPause.release();
    await workspaceRestorePause.started;

    expect(values.get(TOKEN_KEY)).toBe("token-old");
    expect(values.has(WORKSPACE_KEY)).toBe(false);
    expect(values.get(TRANSACTION_KEY)).toBe("session");
    workspaceRestorePause.release();

    expect(await staleCommit).toBe(false);
    expect(values.get(TOKEN_KEY)).toBe("token-old");
    expect(values.get(WORKSPACE_KEY)).toBe("workspace-old");
    expect(values.has(TRANSACTION_KEY)).toBe(false);
  });

  test("quarantines token state when its rollback cannot restore a superseded token", async () => {
    await hydrate("token-old", "workspace-old");
    const paused = pause({ kind: "set", key: TOKEN_KEY, value: "token-new" });

    let identityIsCurrent = true;
    const staleCommit = commitTokenIfCurrent(
      "token-new",
      "token-old",
      getTokenMutationRevision(),
      () => identityIsCurrent,
    );
    await paused.started;
    identityIsCurrent = false;
    failWrite({ kind: "set", key: TOKEN_KEY, value: "token-old" });
    failWrite({ kind: "delete", key: TOKEN_KEY });
    paused.release();

    await expect(staleCommit).rejects.toThrow("Could not restore or clear the stored session");

    expect(values.get(TOKEN_KEY)).toBe("token-new");
    expect(values.has(WORKSPACE_KEY)).toBe(false);
    expect(values.get(TRANSACTION_KEY)).toBe("session");
    expect(getToken()).toBeNull();
    expect(getWorkspaceId()).toBeNull();
    await expectFreshRestartHydration(null, null);
    expect(values.has(TOKEN_KEY)).toBe(false);
    expect(values.has(WORKSPACE_KEY)).toBe(false);
    expect(values.has(TRANSACTION_KEY)).toBe(false);
  });

  test("does not publish an old token load after a newer token commit queues", async () => {
    values.set(TOKEN_KEY, "token-old");
    const snapshots: (string | null)[] = [];
    const unsubscribe = subscribeToken(() => snapshots.push(getToken()));
    const paused = pause({ kind: "get", key: TOKEN_KEY, value: "token-old" });

    try {
      const loading = loadToken();
      await paused.started;
      const saving = commitTokenForIdentity("token-new", captureApiRequestIdentity());
      paused.release();

      expect(await loading).toBeNull();
      expect(await saving).toBe(true);
      expect(snapshots).toEqual(["token-new"]);
      expect(getToken()).toBe("token-new");
      expect(values.get(TOKEN_KEY)).toBe("token-new");
    } finally {
      paused.release();
      unsubscribe();
    }
  });

  test("does not publish an old Workspace load after a token change queues", async () => {
    await hydrate("token-current", "workspace-current");
    const snapshots: (string | null)[] = [];
    const unsubscribe = subscribeWorkspaceId(() => snapshots.push(getWorkspaceId()));
    const paused = pause({ kind: "get", key: WORKSPACE_KEY, value: "workspace-old" });

    try {
      const loading = loadWorkspaceId();
      await paused.started;
      const saving = commitTokenForIdentity("token-new", captureApiRequestIdentity());
      paused.release();

      expect(await loading).toBe("workspace-current");
      expect(await saving).toBe(true);
      expect(snapshots).toEqual([null]);
      expect(getWorkspaceId()).toBeNull();
      expect(values.has(WORKSPACE_KEY)).toBe(false);
    } finally {
      paused.release();
      unsubscribe();
    }
  });

  test("lets a token commit win over a Workspace selection queued behind it", async () => {
    await hydrate("token-old", "workspace-old");
    const tokenPause = pause({ kind: "set", key: TOKEN_KEY, value: "token-new" });

    const tokenCommit = commitTokenForIdentity("token-new", captureApiRequestIdentity());
    await tokenPause.started;
    const workspaceCommit = commitWorkspaceIdForIdentity(
      "workspace-stale",
      captureApiRequestIdentity(),
    );
    tokenPause.release();

    expect(await tokenCommit).toBe(true);
    expect(await workspaceCommit).toBe(false);
    expect(getToken()).toBe("token-new");
    expect(getWorkspaceId()).toBeNull();
    expect(values.get(TOKEN_KEY)).toBe("token-new");
    expect(values.has(WORKSPACE_KEY)).toBe(false);
  });

  test("repairs a superseded token write before a newer failing write runs", async () => {
    await hydrate("token-old", "workspace-old");
    const paused = pause({ kind: "set", key: TOKEN_KEY, value: "token-stale" });

    const staleCommit = commitTokenForIdentity("token-stale", captureApiRequestIdentity());
    await paused.started;
    const newerIdentity = captureApiRequestIdentity();
    failWrite({ kind: "set", key: TOKEN_KEY, value: "token-failed" });
    const newerCommit = commitTokenForIdentity("token-failed", newerIdentity);
    paused.release();

    expect(await staleCommit).toBe(false);
    await expect(newerCommit).rejects.toThrow("SecureStore write failed");
    expect(values.get(TOKEN_KEY)).toBe("token-old");
    expect(values.get(WORKSPACE_KEY)).toBe("workspace-old");
    expect(getToken()).toBe("token-old");
    expect(getWorkspaceId()).toBe("workspace-old");
  });

  for (const crashState of [
    {
      name: "after clearing the old Workspace",
      token: "token-old",
      workspaceId: null,
      transaction: "session",
      expectedToken: null,
      expectedWorkspaceId: null,
    },
    {
      name: "after making the replacement token durable",
      token: "token-new",
      workspaceId: null,
      transaction: "session",
      expectedToken: null,
      expectedWorkspaceId: null,
    },
    {
      name: "while restoring the old session",
      token: "token-old",
      workspaceId: null,
      transaction: "session",
      expectedToken: null,
      expectedWorkspaceId: null,
    },
    {
      name: "after restoring the old keys but before committing the rollback",
      token: "token-old",
      workspaceId: "workspace-old",
      transaction: "session",
      expectedToken: null,
      expectedWorkspaceId: null,
    },
    {
      name: "after committing the old session rollback",
      token: "token-old",
      workspaceId: "workspace-old",
      transaction: null,
      expectedToken: "token-old",
      expectedWorkspaceId: "workspace-old",
    },
  ]) {
    test(`fresh startup is safe ${crashState.name}`, async () => {
      writeValue(TOKEN_KEY, crashState.token);
      writeValue(WORKSPACE_KEY, crashState.workspaceId);
      writeValue(TRANSACTION_KEY, crashState.transaction);

      await expectFreshRestartHydration(crashState.expectedToken, crashState.expectedWorkspaceId);
    });
  }

  test("a fresh Workspace load independently refuses a marked session", async () => {
    values.set(TOKEN_KEY, "token-new");
    values.set(WORKSPACE_KEY, "workspace-old");
    values.set(TRANSACTION_KEY, "session");
    const restarted = createIdentityStore(secureStore);

    expect(await restarted.loadWorkspaceId()).toBeNull();
    expect(restarted.getToken()).toBeNull();
    expect(restarted.getWorkspaceId()).toBeNull();
    expect(values.has(TOKEN_KEY)).toBe(false);
    expect(values.has(WORKSPACE_KEY)).toBe(false);
  });

  test("a fresh startup keeps the token but refuses a marked Workspace", async () => {
    values.set(TOKEN_KEY, "token-current");
    values.set(WORKSPACE_KEY, "workspace-stale");
    values.set(TRANSACTION_KEY, "workspace");

    await expectFreshRestartHydration("token-current", null);
    expect(values.get(TOKEN_KEY)).toBe("token-current");
    expect(values.has(WORKSPACE_KEY)).toBe(false);
    expect(values.has(TRANSACTION_KEY)).toBe(false);
  });

  test("a later startup retries recovery when the transaction marker could not be cleared", async () => {
    values.set(TOKEN_KEY, "token-new");
    values.set(WORKSPACE_KEY, "workspace-old");
    values.set(TRANSACTION_KEY, "session");
    failWrite({ kind: "delete", key: TRANSACTION_KEY });
    const firstRestart = createIdentityStore(secureStore);

    expect(await firstRestart.loadToken()).toBeNull();
    expect(values.has(TOKEN_KEY)).toBe(false);
    expect(values.has(WORKSPACE_KEY)).toBe(false);
    expect(values.get(TRANSACTION_KEY)).toBe("session");

    const secondRestart = createIdentityStore(secureStore);
    expect(await secondRestart.loadToken()).toBeNull();
    expect(values.has(TRANSACTION_KEY)).toBe(false);
  });
});

async function hydrate(nextToken: string | null, nextWorkspaceId: string | null): Promise<void> {
  writeValue(TOKEN_KEY, nextToken);
  writeValue(WORKSPACE_KEY, nextWorkspaceId);
  await loadToken();
  await loadWorkspaceId();
}

function writeValue(key: string, value: string | null): void {
  if (value) values.set(key, value);
  else values.delete(key);
}

async function expectFreshRestartHydration(
  expectedToken: string | null,
  expectedWorkspaceId: string | null,
): Promise<void> {
  const restarted = createIdentityStore(secureStore);
  expect(await restarted.loadToken()).toBe(expectedToken);
  expect(await restarted.loadWorkspaceId()).toBe(expectedWorkspaceId);
  expect(restarted.getToken()).toBe(expectedToken);
  expect(restarted.getWorkspaceId()).toBe(expectedWorkspaceId);
}
