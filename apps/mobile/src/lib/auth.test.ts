import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";

import {
  mockSecureStore,
  SERVER_KEY,
  TOKEN_KEY,
  WORKSPACE_KEY,
} from "../../tests/fixtures/secure-store";

mock.module("expo-constants", () => ({
  default: { expoConfig: { version: "test" } },
}));
mock.module("react-native", () => ({ Platform: { OS: "ios" }, useColorScheme: () => "light" }));
const { values, pause, failWrite } = mockSecureStore();

const { clearServer, getServer, setServer } = await import("./server");
const { getToken, loadToken, loadWorkspaceId } = await import("./api/token-store");
const { captureApiRequestIdentity, commitTokenForIdentity } = await import("./api/client");
const { login, pollPairing, signOut, verifyTotp } = await import("./auth");

describe("auth request identity", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(async () => {
    values.clear();
    await loadToken();
    await loadWorkspaceId();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  for (const transition of [
    { action: "set", outcome: "success" },
    { action: "set", outcome: "failure" },
    { action: "clear", outcome: "success" },
    { action: "clear", outcome: "failure" },
  ] as const) {
    test(`does not save a login captured during a pending server ${transition.action} ${transition.outcome}`, async () => {
      const request = deferredFetch();
      const previousServer = `https://old-${transition.action}-${transition.outcome}.example.com`;
      await setServer(previousServer);
      const serverOperation = {
        kind: transition.action === "set" ? "set" : "delete",
        key: SERVER_KEY,
      } as const;
      const serverPause = pause(serverOperation);
      if (transition.outcome === "failure")
        failWrite(serverOperation, "SecureStore server write failed");
      const serverTransition =
        transition.action === "set"
          ? setServer("https://replacement-pending-login.example.com")
          : clearServer();
      await serverPause.started;
      const signingIn = login("founder@example.com", "password");
      await request.started.promise;
      request.respond({ token: "token-old-server" });
      const signInOutcome = await signingIn.then(
        () => "signed-in",
        (cause: unknown) => (cause instanceof Error ? cause.name : "unknown-error"),
      );
      serverPause.release();
      const serverOutcome = await serverTransition.then(
        () => "success",
        () => "failure",
      );

      expect(signInOutcome).toBe("AbortError");
      expect(serverOutcome).toBe(transition.outcome);
      expect(getServer()?.baseUrl).toBe(
        transition.action === "set" && transition.outcome === "success"
          ? "https://replacement-pending-login.example.com"
          : transition.action === "clear" && transition.outcome === "success"
            ? undefined
            : previousServer,
      );
      expect(values.get(SERVER_KEY)).toBe(getServer()?.baseUrl);
      expect(getToken()).toBeNull();
      expect(values.has(TOKEN_KEY)).toBe(false);
    });
  }

  test("a refused sign-in says what the server said", async () => {
    await setServer("https://refused-login.example.com");
    globalThis.fetch = Object.assign(
      async () =>
        Response.json(
          { title: "Unauthorized", status: 401, detail: "Email or password is incorrect." },
          { status: 401, headers: { "Content-Type": "application/problem+json" } },
        ),
      { preconnect: () => undefined },
    );

    await expect(login("founder@example.com", "wrong")).rejects.toThrow(
      "Email or password is incorrect.",
    );
  });

  const methods = {
    login: () => login("founder@example.com", "password"),
    pairing: () => pollPairing("device-code"),
    TOTP: () => verifyTotp("mfa-token", "123456"),
  };
  for (const [method, change] of [
    ["login", "server"],
    ["pairing", "server"],
    ["TOTP", "server"],
    ["login", "token"],
    ["pairing", "token"],
  ] as const) {
    test(`does not save a stale ${method} response after a ${change} change`, async () => {
      const request = deferredFetch();
      await setServer(`https://old-${method}-${change}.example.com`);
      const result = methods[method]();
      await request.started.promise;
      if (change === "server") await setServer("https://new.example.com");
      else
        expect(await commitTokenForIdentity("token-new", captureApiRequestIdentity())).toBe(true);
      request.respond(
        method === "pairing"
          ? { status: "approved", token: "token-stale" }
          : { token: "token-stale" },
      );

      await expect(result).rejects.toMatchObject({ name: "AbortError" });
      expect(getToken()).toBe(change === "server" ? null : "token-new");
      expect(values.get(TOKEN_KEY)).toBe(change === "server" ? undefined : "token-new");
    });
  }

  test("does not finish pairing after its screen aborts during token persistence", async () => {
    const request = deferredFetch();
    await setServer("https://pairing-cancel.example.com");
    const tokenPause = pause({ kind: "set", key: TOKEN_KEY });
    const controller = new AbortController();
    const polling = pollPairing("device-code", controller.signal);
    await request.started.promise;
    request.respond({ status: "approved", token: "abandoned-token" });
    await tokenPause.started;

    controller.abort();
    tokenPause.release();

    await expect(polling).rejects.toMatchObject({ name: "AbortError" });
    expect(getToken()).toBeNull();
    expect(values.has(TOKEN_KEY)).toBe(false);
  });

  test("does not finish login after its screen aborts the request", async () => {
    const request = deferredFetch();
    await setServer("https://login-cancel.example.com");
    const controller = new AbortController();
    const signingIn = login("founder@example.com", "password", controller.signal);
    await request.started.promise;

    controller.abort();
    request.respond({ token: "abandoned-token" });

    await expect(signingIn).rejects.toMatchObject({ name: "AbortError" });
    expect(getToken()).toBeNull();
    expect(values.has(TOKEN_KEY)).toBe(false);
  });

  test("does not let an old logout clear a newer token", async () => {
    const request = deferredFetch();
    await setServer("https://old-logout.example.com");
    await hydrate("token-old", "workspace-old");
    const signingOut = signOut();
    await request.started.promise;
    expect(await commitTokenForIdentity("token-new", captureApiRequestIdentity())).toBe(true);
    request.respond(undefined, 204);

    expect(await signingOut).toBe(false);
    expect(getToken()).toBe("token-new");
    expect(values.get(TOKEN_KEY)).toBe("token-new");
    expect(values.has(WORKSPACE_KEY)).toBe(false);
  });
});

async function hydrate(token: string, workspaceId: string): Promise<void> {
  values.set(TOKEN_KEY, token);
  values.set(WORKSPACE_KEY, workspaceId);
  await loadToken();
  await loadWorkspaceId();
}

function deferredFetch() {
  const started = Promise.withResolvers<void>();
  const response = Promise.withResolvers<Response>();
  globalThis.fetch = (async () => {
    started.resolve();
    return response.promise;
  }) as unknown as typeof fetch;
  return {
    started,
    respond(body?: unknown, status = 200) {
      response.resolve(
        new Response(body === undefined ? null : JSON.stringify(body), {
          status,
          headers: body === undefined ? undefined : { "content-type": "application/json" },
        }),
      );
    },
  };
}
