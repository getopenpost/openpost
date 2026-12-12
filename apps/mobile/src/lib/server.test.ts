import { beforeEach, describe, expect, mock, test } from "bun:test";

import {
  mockSecureStore,
  SERVER_KEY,
  TOKEN_KEY,
  WORKSPACE_KEY,
  TRANSACTION_KEY,
} from "../../tests/fixtures/secure-store";

mock.module("expo/fetch", () => ({
  fetch: (input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init),
}));

const { values, secureStore, pause, failWrite } = mockSecureStore();

const { clearServer, getServer, loadServer, setServer, updateServerHeaders, probeServer } =
  await import("./server");
const { createIdentityStore } = await import("./identity-store");
const { getToken, getWorkspaceId, loadToken, loadWorkspaceId } = await import("./api/token-store");

describe("server persistence", () => {
  beforeEach(async () => {
    await clearServer();
    values.clear();
  });

  test("stores proxy credentials with the server and updates them without losing the session", async () => {
    const headers = [{ name: "CF-Access-Client-Secret", value: "proxy-secret" }];
    await setServer("https://proxy.example.com", headers);
    values.set(TOKEN_KEY, "session-token");
    values.set(WORKSPACE_KEY, "workspace");
    await loadToken();
    await loadWorkspaceId();
    expect(getServer()?.headers).toEqual(headers);
    const restarted = createIdentityStore(secureStore);
    await restarted.loadServerBaseUrl();
    expect(restarted.getServerHeaders()).toEqual(headers);
    await updateServerHeaders([{ name: "P-Access-Token", value: "replacement" }]);
    expect(getToken()).toBe("session-token");
    expect(getWorkspaceId()).toBe("workspace");
    expect(getServer()?.headers).toEqual([{ name: "P-Access-Token", value: "replacement" }]);
    await clearServer();
    expect(values.has("openpost.server.headers")).toBe(false);
  });

  test("rolls back failed proxy credential edits with the session intact", async () => {
    const headers = [{ name: "P-Access-Token", value: "old-secret" }];
    await setServer("https://proxy.example.com", headers);
    values.set(TOKEN_KEY, "session-token");
    values.set(WORKSPACE_KEY, "workspace");
    await loadToken();
    await loadWorkspaceId();
    failWrite({ kind: "delete", key: "openpost.server.headers" }, "SecureStore cleanup failed");
    await expect(updateServerHeaders([])).rejects.toThrow("SecureStore cleanup failed");
    expect(getServer()?.headers).toEqual(headers);
    expect(JSON.parse(values.get("openpost.server.headers")!)).toEqual(headers);
    expect(getToken()).toBe("session-token");
    expect(getWorkspaceId()).toBe("workspace");
    expect(values.has(TRANSACTION_KEY)).toBe(false);
  });

  test("sends proxy credentials on the initial readiness probe", async () => {
    const originalFetch = globalThis.fetch;
    const requests: Request[] = [];
    globalThis.fetch = Object.assign(
      async (input: string | URL | Request, init?: RequestInit) => {
        requests.push(new Request(input, init));
        return Response.json({ status: "ready" });
      },
      { preconnect: originalFetch.preconnect },
    );
    try {
      expect(
        await probeServer("https://proxy.example.com", [
          { name: "P-Access-Token", value: "proxy-secret" },
        ]),
      ).toEqual({ ok: true, baseUrl: "https://proxy.example.com" });
      expect(requests[0]?.headers.get("P-Access-Token")).toBe("proxy-secret");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("keeps the server snapshot stable until the selected server changes", async () => {
    values.set(SERVER_KEY, "https://app.openpo.st");
    await loadServer();
    const hosted = getServer();
    expect(hosted).toEqual({ baseUrl: "https://app.openpo.st", isHosted: true, headers: [] });
    expect(getServer()).toBe(hosted);

    await loadServer();
    expect(getServer()).toBe(hosted);

    await setServer("https://social.example.com");
    const selfHosted = getServer();
    expect(selfHosted).toEqual({
      baseUrl: "https://social.example.com",
      isHosted: false,
      headers: [],
    });
    expect(selfHosted).not.toBe(hosted);
    expect(getServer()).toBe(selfHosted);

    await clearServer();
    expect(getServer()).toBeNull();
  });

  test("switches servers atomically once the replacement is durable", async () => {
    await setServer("https://social.example.com");

    expect(await loadServer()).toEqual({
      baseUrl: "https://social.example.com",
      isHosted: false,
      headers: [],
    });
    expect(values.get(SERVER_KEY)).toBe("https://social.example.com");

    values.set(TOKEN_KEY, "token-old");
    values.set(WORKSPACE_KEY, "workspace-old");
    await loadToken();
    await loadWorkspaceId();

    await setServer("https://new-session.example.com");

    expect(getServer()?.baseUrl).toBe("https://new-session.example.com");
    expect(getToken()).toBeNull();
    expect(getWorkspaceId()).toBeNull();
    expect(values.get(SERVER_KEY)).toBe("https://new-session.example.com");
    expect(values.has(TOKEN_KEY)).toBe(false);
    expect(values.has(WORKSPACE_KEY)).toBe(false);
    expect(values.has(TRANSACTION_KEY)).toBe(false);
  });

  test("restores the whole identity when a replacement server cannot be stored", async () => {
    const headers = [{ name: "P-Access-Token", value: "old-proxy-secret" }];
    await setServer("https://old-restored.example.com", headers);
    values.set(TOKEN_KEY, "token-old");
    values.set(WORKSPACE_KEY, "workspace-old");
    await loadToken();
    await loadWorkspaceId();
    const failingServerValue = "https://failed-restored.example.com";
    failWrite(
      { kind: "set", key: SERVER_KEY, value: failingServerValue },
      "SecureStore set failed",
    );

    await expect(
      setServer(failingServerValue, [{ name: "P-Access-Token", value: "new-proxy-secret" }]),
    ).rejects.toThrow("SecureStore set failed");

    expect(getServer()?.baseUrl).toBe("https://old-restored.example.com");
    expect(getServer()?.headers).toEqual(headers);
    expect(JSON.parse(values.get("openpost.server.headers")!)).toEqual(headers);
    expect(getToken()).toBe("token-old");
    expect(getWorkspaceId()).toBe("workspace-old");
    expect(values.get(SERVER_KEY)).toBe("https://old-restored.example.com");
    expect(values.get(TOKEN_KEY)).toBe("token-old");
    expect(values.get(WORKSPACE_KEY)).toBe("workspace-old");
    expect(values.has(TRANSACTION_KEY)).toBe(false);
  });

  test("quarantines an interrupted server change and retries until clean", async () => {
    const seedInterruptedChange = () => {
      values.set(SERVER_KEY, "https://aborted-server.example.com");
      values.set(TOKEN_KEY, "token-from-old-server");
      values.set(WORKSPACE_KEY, "workspace-from-old-server");
      values.set(
        "openpost.server.headers",
        JSON.stringify([{ name: "X-Proxy", value: "untrusted" }]),
      );
      values.set(TRANSACTION_KEY, "server");
    };

    seedInterruptedChange();
    const restarted = createIdentityStore(secureStore);

    expect(await restarted.loadServerBaseUrl()).toBeNull();
    expect(await restarted.loadToken()).toBeNull();
    expect(await restarted.loadWorkspaceId()).toBeNull();
    expect(values.has(SERVER_KEY)).toBe(false);
    expect(values.has("openpost.server.headers")).toBe(false);
    expect(values.has(TOKEN_KEY)).toBe(false);
    expect(values.has(WORKSPACE_KEY)).toBe(false);
    expect(values.has(TRANSACTION_KEY)).toBe(false);

    // A failed quarantine delete retries on the next startup instead of
    // leaving residue behind.
    seedInterruptedChange();
    failWrite({ kind: "delete", key: SERVER_KEY }, "SecureStore delete failed");

    const firstRestart = createIdentityStore(secureStore);
    expect(await firstRestart.loadServerBaseUrl()).toBeNull();
    expect(values.get(SERVER_KEY)).toBe("https://aborted-server.example.com");
    expect(values.has(TOKEN_KEY)).toBe(false);
    expect(values.has(WORKSPACE_KEY)).toBe(false);
    expect(values.get(TRANSACTION_KEY)).toBe("server");

    const secondRestart = createIdentityStore(secureStore);
    expect(await secondRestart.loadServerBaseUrl()).toBeNull();
    expect(values.has(SERVER_KEY)).toBe(false);
    expect(values.has(TRANSACTION_KEY)).toBe(false);

    // A commit attempted while recovery is incomplete aborts and keeps the
    // trusted server instead of snapshotting residue.
    values.set(SERVER_KEY, "https://trusted-server.example.com");
    values.set(TOKEN_KEY, "quarantined-token");
    values.set(WORKSPACE_KEY, "quarantined-workspace");
    values.set(TRANSACTION_KEY, "session");
    failWrite({ kind: "delete", key: TOKEN_KEY }, "SecureStore cleanup failed");
    const replacement = "https://replacement-after-recovery.example.com";
    failWrite({ kind: "set", key: SERVER_KEY, value: replacement }, "SecureStore set failed");
    const interrupted = createIdentityStore(secureStore);

    await expect(interrupted.commitServerBaseUrl(replacement)).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(values.get(SERVER_KEY)).toBe("https://trusted-server.example.com");
    expect(values.get(TOKEN_KEY)).toBe("quarantined-token");
    expect(values.has(WORKSPACE_KEY)).toBe(false);
    expect(values.get(TRANSACTION_KEY)).toBe("session");

    const recovered = createIdentityStore(secureStore);
    expect(await recovered.loadServerBaseUrl()).toBe("https://trusted-server.example.com");
    expect(await recovered.loadToken()).toBeNull();
    expect(values.has(TOKEN_KEY)).toBe(false);
    expect(values.has(TRANSACTION_KEY)).toBe(false);
  });

  test("suppresses stale loads and superseded writes during a server change", async () => {
    const paused = pause({ kind: "get", key: SERVER_KEY, value: "https://old.example.com" });

    const loading = loadServer();
    await paused.started;
    const setting = setServer("https://new.example.com");
    paused.release();

    expect(await loading).toBeNull();
    await setting;
    expect(getServer()?.baseUrl).toBe("https://new.example.com");
    expect(values.get(SERVER_KEY)).toBe("https://new.example.com");

    // A superseded write aborts instead of racing the newer failing write,
    // and the last durable server wins.
    await setServer("https://old.example.com");
    const writePause = pause({ kind: "set", key: SERVER_KEY });

    const staleSetting = setServer("https://stale.example.com");
    await writePause.started;
    const failingServerValue = "https://failed.example.com";
    failWrite(
      { kind: "set", key: SERVER_KEY, value: failingServerValue },
      "SecureStore set failed",
    );
    const newerSetting = setServer(failingServerValue);
    const newerOutcome = newerSetting.then(
      () => null,
      (cause: unknown) => cause,
    );
    writePause.release();

    await expect(staleSetting).rejects.toMatchObject({ name: "AbortError" });
    expect(await newerOutcome).toMatchObject({ message: "SecureStore set failed" });
    expect(values.get(SERVER_KEY)).toBe("https://old.example.com");
    expect(getServer()?.baseUrl).toBe("https://old.example.com");
  });
});
