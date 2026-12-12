import { beforeEach, describe, expect, test } from "bun:test";

import type { WorkspaceSelectionState } from "./workspace-selection";

import {
  mockSecureStore,
  SERVER_KEY,
  TOKEN_KEY,
  WORKSPACE_KEY,
} from "../../tests/fixtures/secure-store";

const { values, pause, failWrite } = mockSecureStore();

const { clearServer, getServer, setServer } = await import("./server");
const { getWorkspaceId, loadToken, loadWorkspaceId, subscribeWorkspaceId } =
  await import("./api/token-store");
const { captureApiRequestIdentity, commitTokenForIdentity } = await import("./api/client");
const { automaticWorkspaceSelectionId, completeWorkspaceSelection, selectWorkspaceForNavigation } =
  await import("./workspace-selection");

describe("workspace selection", () => {
  beforeEach(async () => {
    values.clear();
    await setServer("https://old.example.com");
    values.set(TOKEN_KEY, "token-current");
    values.set(WORKSPACE_KEY, "workspace-old");
    await loadToken();
    await loadWorkspaceId();
  });

  test("persists, publishes, and navigates for the current identity", async () => {
    const snapshots: (string | null)[] = [];
    const unsubscribe = subscribeWorkspaceId(() => snapshots.push(getWorkspaceId()));
    let navigationCount = 0;

    try {
      expect(
        await completeWorkspaceSelection("workspace-new", () => {
          navigationCount += 1;
        }),
      ).toBe(true);
      expect(navigationCount).toBe(1);
      expect(values.get(WORKSPACE_KEY)).toBe("workspace-new");
      expect(getWorkspaceId()).toBe("workspace-new");
      expect(snapshots).toEqual(["workspace-new"]);
    } finally {
      unsubscribe();
    }
  });

  test("does not persist, publish, or navigate after a server change queues", async () => {
    const workspacePause = pause({ kind: "set", key: WORKSPACE_KEY, value: "workspace-stale" });
    let navigationCount = 0;
    const selection = completeWorkspaceSelection("workspace-stale", () => {
      navigationCount += 1;
    });
    await workspacePause.started;

    const serverPause = pause({ kind: "set", key: SERVER_KEY, value: "https://new.example.com" });
    const serverChange = setServer("https://new.example.com");
    expect(getServer()?.baseUrl).toBe("https://old.example.com");
    workspacePause.release();

    expect(await selection).toBe(false);
    expect(navigationCount).toBe(0);
    expect(values.get(WORKSPACE_KEY)).toBe("workspace-old");
    expect(getWorkspaceId()).toBe("workspace-old");

    await serverPause.started;
    serverPause.release();
    await serverChange;
    expect(values.has(WORKSPACE_KEY)).toBe(false);
    expect(getWorkspaceId()).toBeNull();
  });

  for (const transition of [
    { action: "set", outcome: "success" },
    { action: "set", outcome: "failure" },
    { action: "clear", outcome: "success" },
    { action: "clear", outcome: "failure" },
  ] as const) {
    test(`does not select a Workspace during a pending server ${transition.action} ${transition.outcome}`, async () => {
      const serverOperation =
        transition.action === "set"
          ? { kind: "set" as const, key: SERVER_KEY, value: "https://pending.example.com" }
          : { kind: "delete" as const, key: SERVER_KEY };
      const paused = pause(serverOperation);
      if (transition.outcome === "failure") failWrite(serverOperation);
      const serverTransition =
        transition.action === "set" ? setServer("https://pending.example.com") : clearServer();
      await paused.started;
      let navigationCount = 0;

      const selected = await completeWorkspaceSelection("workspace-new", () => {
        navigationCount += 1;
      });
      paused.release();
      const serverOutcome = await serverTransition.then(
        () => "success",
        () => "failure",
      );

      expect(selected).toBe(false);
      expect(navigationCount).toBe(0);
      expect(serverOutcome).toBe(transition.outcome);
      if (transition.outcome === "success") {
        expect(getWorkspaceId()).toBeNull();
        expect(values.has(WORKSPACE_KEY)).toBe(false);
      } else {
        expect(getWorkspaceId()).toBe("workspace-old");
        expect(values.get(WORKSPACE_KEY)).toBe("workspace-old");
      }
    });
  }

  test("does not publish or navigate when a token change queues during its write", async () => {
    const workspacePause = pause({ kind: "set", key: WORKSPACE_KEY, value: "workspace-stale" });
    let navigationCount = 0;
    const selection = completeWorkspaceSelection("workspace-stale", () => {
      navigationCount += 1;
    });
    await workspacePause.started;
    const newerLogin = commitTokenForIdentity("token-new", captureApiRequestIdentity());
    workspacePause.release();

    expect(await selection).toBe(false);
    expect(await newerLogin).toBe(true);
    expect(navigationCount).toBe(0);
    expect(values.has(WORKSPACE_KEY)).toBe(false);
    expect(getWorkspaceId()).toBeNull();
  });

  test("manual storage failure resets the busy row and exposes a retry", async () => {
    failWrite({ kind: "set", key: WORKSPACE_KEY, value: "workspace-manual" });
    const states: WorkspaceSelectionState[] = [];
    let navigationCount = 0;

    expect(
      await selectWorkspaceForNavigation(
        "workspace-manual",
        () => {
          navigationCount += 1;
        },
        (state) => states.push(state),
      ),
    ).toBe(false);

    expect(states).toEqual([
      { selected: "workspace-manual", error: null, retryWorkspaceId: null },
      {
        selected: null,
        error: "Could not select that workspace. Try again.",
        retryWorkspaceId: "workspace-manual",
      },
    ]);
    expect(navigationCount).toBe(0);
  });

  test("automatic rollback failure resets the busy row and exposes a retry", async () => {
    const automatic = automaticWorkspaceSelectionId(
      [{ id: "workspace-automatic" }],
      null,
      false,
      null,
    );
    expect(automatic).toBe("workspace-automatic");
    if (!automatic) throw new Error("Expected an automatic Workspace");
    const workspacePause = pause({ kind: "set", key: WORKSPACE_KEY, value: automatic });
    const states: WorkspaceSelectionState[] = [];
    const selection = selectWorkspaceForNavigation(
      automatic,
      () => undefined,
      (state) => states.push(state),
    );
    await workspacePause.started;
    const serverChange = setServer("https://new.example.com");
    failWrite({ kind: "set", key: WORKSPACE_KEY, value: "workspace-old" });
    workspacePause.release();

    expect(await selection).toBe(false);
    expect(states.at(-1)).toEqual({
      selected: null,
      error: "Could not select that workspace. Try again.",
      retryWorkspaceId: "workspace-automatic",
    });
    await serverChange;
  });
});
