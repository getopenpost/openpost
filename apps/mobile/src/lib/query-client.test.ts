import { beforeEach, describe, expect, test } from "bun:test";

import { mockSecureStore, SERVER_KEY, TOKEN_KEY } from "../../tests/fixtures/secure-store";

const { values, pause, failWrite } = mockSecureStore();

const { setServer } = await import("./server");
const { getToken, loadToken, loadWorkspaceId } = await import("./api/token-store");
const { captureApiRequestIdentity, commitTokenForIdentity, settleApiUnauthorized } =
  await import("./api/client");
const { queryClient } = await import("./query-client");
const { workspacesOptions } = await import("./queries");

describe("query session cache", () => {
  beforeEach(async () => {
    values.clear();
    await loadToken();
    await loadWorkspaceId();
    queryClient.clear();
  });

  test("clears cached server state when the token or server changes", async () => {
    await setServer("https://cache-clear.example.com");
    const queryKey = ["openpost", "v1", "workspaces"];

    queryClient.setQueryData(queryKey, [{ id: "workspace-1" }]);
    expect(await commitTokenForIdentity("token-2", captureApiRequestIdentity())).toBe(true);
    expect(queryClient.getQueryData(queryKey)).toBeUndefined();

    queryClient.setQueryData(queryKey, [{ id: "workspace-1" }]);
    await setServer("https://another.example.com");
    expect(queryClient.getQueryData(queryKey)).toBeUndefined();
  });

  test("proxy authentication failures preserve the OpenPost session and cached data", async () => {
    await setServer("https://proxy-denied.example.com");
    expect(await commitTokenForIdentity("openpost-token", captureApiRequestIdentity())).toBe(true);
    const key = ["openpost", "v1", "actor-data"];
    queryClient.setQueryData(key, "private");
    for (const challenge of [null, "Basic realm=proxy", "Bearer realm=proxy"]) {
      await settleApiUnauthorized(
        captureApiRequestIdentity(),
        new Response(null, {
          status: 401,
          headers: challenge ? { "WWW-Authenticate": challenge } : {},
        }),
      );
      expect(getToken()).toBe("openpost-token");
      expect(queryClient.getQueryData<string>(key)).toBe("private");
    }
  });

  test("settles a query 401 only against the server and token that started it", async () => {
    await setServer("https://identity.example.com");
    expect(await commitTokenForIdentity("token-a", captureApiRequestIdentity())).toBe(true);
    const staleIdentity = captureApiRequestIdentity();
    expect(await commitTokenForIdentity("token-b", staleIdentity)).toBe(true);

    await settleApiUnauthorized(
      staleIdentity,
      new Response(null, {
        status: 401,
        headers: { "WWW-Authenticate": 'Bearer error="invalid_token"' },
      }),
    );
    expect(getToken()).toBe("token-b");

    queryClient.setQueryData(["openpost", "v1", "actor-data"], "private");
    await settleApiUnauthorized(
      captureApiRequestIdentity(),
      new Response(null, {
        status: 401,
        headers: { "WWW-Authenticate": 'Bearer error="invalid_token"' },
      }),
    );
    expect(getToken()).toBeNull();
    expect(queryClient.getQueryData(["openpost", "v1", "actor-data"])).toBeUndefined();
  });

  test("does not let a query captured during token replacement cancel that replacement", async () => {
    await setServer("https://identity.example.com");
    expect(await commitTokenForIdentity("token-old", captureApiRequestIdentity())).toBe(true);
    const paused = pause({ kind: "set", key: TOKEN_KEY });

    const replacement = commitTokenForIdentity("token-new", captureApiRequestIdentity());
    await paused.started;
    const queryIdentity = captureApiRequestIdentity();
    const settling = settleApiUnauthorized(
      queryIdentity,
      new Response(null, {
        status: 401,
        headers: { "WWW-Authenticate": 'Bearer error="invalid_token"' },
      }),
    );
    paused.release();

    expect(await replacement).toBe(true);
    await settling;
    expect(getToken()).toBe("token-new");
    expect(values.get(TOKEN_KEY)).toBe("token-new");
  });

  test("does not settle a query 401 captured during a failed server transition", async () => {
    await setServer("https://query-before-transition.example.com");
    expect(await commitTokenForIdentity("token-current", captureApiRequestIdentity())).toBe(true);
    const paused = pause({ kind: "set", key: SERVER_KEY });
    const failingServerValue = "https://query-failed-transition.example.com";
    failWrite(
      { kind: "set", key: SERVER_KEY, value: failingServerValue },
      "SecureStore server write failed",
    );
    const transition = setServer(failingServerValue);
    await paused.started;

    await settleApiUnauthorized(
      captureApiRequestIdentity(),
      new Response(null, {
        status: 401,
        headers: { "WWW-Authenticate": 'Bearer error="invalid_token"' },
      }),
    );
    paused.release();
    await expect(transition).rejects.toThrow("SecureStore server write failed");

    expect(getToken()).toBe("token-current");
    expect(values.get(TOKEN_KEY)).toBe("token-current");
    expect(values.get(SERVER_KEY)).toBe("https://query-before-transition.example.com");
  });

  test("routes ordinary query 401 responses through token settlement", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ detail: "Session expired" }), {
        status: 401,
        headers: {
          "Content-Type": "application/problem+json",
          "WWW-Authenticate": 'Bearer error="invalid_token"',
        },
      })) as unknown as typeof fetch;
    try {
      await setServer("https://expired.example.com");
      values.set(TOKEN_KEY, "expired-token");
      await loadToken();

      await expect(queryClient.fetchQuery(workspacesOptions())).rejects.toBeInstanceOf(Error);
      expect(getToken()).toBeNull();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
