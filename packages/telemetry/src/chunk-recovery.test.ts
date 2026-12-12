import { describe, expect, it, vi } from "vitest";
import {
  chunkFailureDiagnostics,
  createChunkRecovery,
  extractFirstPartyAssetPath,
  isChunkLoadError,
  isUnsupportedBrowserError,
  type ChunkRecoveryBudget,
  type ChunkRecoveryOptions,
} from "./chunk-recovery";

const staleMessage =
  "Failed to fetch dynamically imported module: https://marketing.openpo.st/_app/immutable/chunks/old.js?x=1#frag";
const firefoxStaleMessage =
  "error loading dynamically imported module: https://openpo.st/_app/immutable/chunks/C_lq0IyJ.js";

const oldAsset = "/_app/immutable/chunks/old.js";
const noURL = "Failed to fetch dynamically imported module";
const safariMessage = "Importing a module script failed.";
const lookbehind = new SyntaxError("Invalid regular expression: invalid group specifier name");

// A new document gets its own controller, but reloads share session storage.
function session(options: ChunkRecoveryOptions = {}) {
  let budget: ChunkRecoveryBudget | null = null;
  const scheduleReload = vi.fn();
  const notifyManual = vi.fn();
  const open = (overrides: ChunkRecoveryOptions = {}) =>
    createChunkRecovery({
      online: () => true,
      fetchAssetStatus: async (path) => (path === oldAsset ? 404 : null),
      loadBudget: () => budget,
      saveBudget: (next) => {
        budget = next;
      },
      scheduleReload,
      notifyManual,
      ...options,
      ...overrides,
    });
  return {
    open,
    scheduleReload,
    notifyManual,
    get budget() {
      return budget;
    },
  };
}

describe("chunk failure classification", () => {
  it("matches stale import messages without treating them as deployment proof", () => {
    expect(isChunkLoadError(new Error(staleMessage))).toBe(true);
    expect(isChunkLoadError("Importing a module script failed")).toBe(true);
    expect(isChunkLoadError(new Error("Failed to fetch /_app/immutable/chunk.js"))).toBe(true);
    expect(isChunkLoadError(new Error("Failed to load url /_app/immutable/nodes/2.js"))).toBe(true);
    // Firefox wording for the same stale-deployment failure.
    expect(isChunkLoadError(new Error(firefoxStaleMessage))).toBe(true);
    expect(isChunkLoadError(new Error(" ordinary TypeError "))).toBe(false);
  });

  it("never routes unsupported-browser syntax failures to recovery", () => {
    expect(isUnsupportedBrowserError(lookbehind)).toBe(true);
    expect(isUnsupportedBrowserError(new TypeError(staleMessage))).toBe(false);
  });

  it("keeps only a first-party immutable asset pathname and strips queries", () => {
    expect(extractFirstPartyAssetPath(staleMessage)).toBe("/_app/immutable/chunks/old.js");
    expect(extractFirstPartyAssetPath(firefoxStaleMessage)).toBe(
      "/_app/immutable/chunks/C_lq0IyJ.js",
    );
    expect(extractFirstPartyAssetPath("Failed to fetch dynamically imported module")).toBe(null);
    expect(
      extractFirstPartyAssetPath(
        "Failed to fetch https://cdn.evil.test/evil.js with /_app/immutable/ nearby",
      ),
    ).toBe(null);
    expect(extractFirstPartyAssetPath("Failed to fetch /_app/immutable/chunk.css")).toBe(
      "/_app/immutable/chunk.css",
    );
  });

  it("labels failures with the stale asset and missing engine features only", () => {
    expect(chunkFailureDiagnostics(new TypeError(staleMessage))).toEqual({
      chunk_asset: "/_app/immutable/chunks/old.js",
    });
    expect(chunkFailureDiagnostics(firefoxStaleMessage)).toEqual({
      chunk_asset: "/_app/immutable/chunks/C_lq0IyJ.js",
    });
    expect(chunkFailureDiagnostics(lookbehind)).toEqual({ unsupported_browser: "true" });
    expect(chunkFailureDiagnostics(new Error("Cannot read properties of undefined"))).toEqual({});
    expect(chunkFailureDiagnostics({ status: 500 })).toEqual({});
  });
});

describe("bounded chunk recovery", () => {
  it("makes one recovery decision when one failure arrives through every source", async () => {
    const tab = session();
    const controller = tab.open();
    const error = new TypeError(staleMessage);
    const decisions = await Promise.all([
      controller.recover(error),
      controller.recover(error),
      controller.recover(new TypeError(staleMessage)),
    ]);
    expect(decisions.map(({ kind }) => kind)).toEqual(["reloaded", "reloaded", "reloaded"]);
    expect(tab.scheduleReload).toHaveBeenCalledOnce();
    expect(tab.budget).toEqual({ total: 1, perAsset: { [oldAsset]: 1 } });
  });

  it("bounds persistent failures across documents and assets", async () => {
    const a = "/_app/immutable/chunks/a.js";
    const b = "/_app/immutable/chunks/b.js";
    const tab = session({ fetchAssetStatus: async (path) => ([a, b].includes(path) ? 200 : null) });
    const error = (path: string) => new TypeError(`${noURL}: ${path}`);
    const first = tab.open();
    expect(await first.recover(error(a))).toMatchObject({ kind: "reloaded" });
    expect(await first.recover(error(a))).toMatchObject({ kind: "reloaded" });
    expect(tab.scheduleReload).toHaveBeenCalledOnce();
    // A failed document cannot claim recovery merely because navigation continues.
    first.markHealthyNavigation();

    for (const attempt of [2, 3]) {
      expect(await tab.open().recover(error(a))).toMatchObject({ kind: "reloaded", attempt });
    }
    for (const path of [a, b]) {
      expect(await tab.open().recover(error(path))).toMatchObject({
        kind: "manual",
        reason: "budget-exhausted",
      });
    }
    expect(tab.budget).toEqual({ total: 3, perAsset: { [a]: 3 } });
  });

  it("reloads a missing asset only once until the route succeeds", async () => {
    const tab = session();
    const error = () => new TypeError(`${noURL}: ${oldAsset}`);
    expect((await tab.open().recover(error())).kind).toBe("reloaded");
    expect(await tab.open().recover(error())).toMatchObject({
      kind: "manual",
      reason: "budget-exhausted",
    });
  });

  it("allows the same served asset to recover again after a healthy route", async () => {
    const path = "/_app/immutable/nodes/detail.js";
    const tab = session({ fetchAssetStatus: async (asset) => (asset === path ? 200 : null) });
    const error = () => new TypeError(`${noURL}: ${path}`);
    expect((await tab.open().recover(error())).kind).toBe("reloaded");
    tab.open().markHealthyNavigation();
    expect(tab.budget).toEqual({ total: 0, perAsset: {} });
    expect((await tab.open().recover(error())).kind).toBe("reloaded");
    expect(tab.scheduleReload).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["offline", staleMessage, { online: () => false }],
    [
      "unpersistable",
      staleMessage,
      {
        loadBudget: () => {
          throw new Error("Storage unavailable");
        },
      },
    ],
    ["probe-failed", staleMessage, { fetchAssetStatus: async () => null }],
    ["same-build", noURL, { runningBuild: "abc", fetchCurrentBuild: async () => "abc" }],
    ["unclassified", noURL, {}],
  ] as const)(
    "shows manual recovery without reloading for %s",
    async (reason, message, options) => {
      const tab = session(options);
      expect(await tab.open().recover(new TypeError(message))).toMatchObject({
        kind: "manual",
        reason,
      });
      expect(tab.scheduleReload).not.toHaveBeenCalled();
      expect(tab.notifyManual).toHaveBeenCalledOnce();
    },
  );

  it("reports a failed reload separately from unavailable storage", async () => {
    const tab = session({
      scheduleReload: () => {
        throw new Error("Navigation blocked");
      },
    });
    const info = { assetPath: oldAsset, reason: "reload-failed", probeStatus: null };
    expect(await tab.open().recover(new TypeError(staleMessage))).toEqual({
      kind: "manual",
      ...info,
    });
    expect(tab.notifyManual.mock.calls).toEqual([[info]]);
  });

  it("reloads on a verified build change and protects dirty editors", async () => {
    const fetchCurrentBuild = vi.fn(async () => "build-b");
    const tab = session({ runningBuild: "build-a", fetchCurrentBuild });
    const dirty = tab.open({ canAutoReload: () => false });
    expect(await dirty.recover(new TypeError(staleMessage))).toMatchObject({
      kind: "manual",
      reason: "manual-policy",
    });
    expect(tab.scheduleReload).not.toHaveBeenCalled();
    expect(fetchCurrentBuild).not.toHaveBeenCalled();

    expect((await tab.open().recover(new TypeError(noURL))).kind).toBe("reloaded");
    expect(tab.scheduleReload).toHaveBeenCalledOnce();
  });

  it("reloads URL-less failures once per running build after a verified deployment change", async () => {
    const tab = session({ checkForUpdate: async () => true });
    const recover = (runningBuild: string) =>
      tab.open({ runningBuild }).recover(new TypeError(safariMessage));
    expect((await recover("rev-a")).kind).toBe("reloaded");
    expect(await recover("rev-a")).toMatchObject({ kind: "manual", reason: "budget-exhausted" });
    expect((await recover("rev-b")).kind).toBe("reloaded");
    expect(tab.budget).toEqual({
      total: 2,
      perAsset: { "stale-update:rev-a": 1, "stale-update:rev-b": 1 },
    });
  });

  it.each<[string, () => Promise<boolean | null>]>([
    ["same-build", async () => false],
    ["unclassified", async () => null],
    ["unclassified", async () => Promise.reject(new Error("offline"))],
  ])("keeps manual retry for a %s deployment check (%#)", async (reason, check) => {
    const checkForUpdate = vi.fn(check);
    const tab = session({ checkForUpdate });
    expect(await tab.open().recover(new TypeError(safariMessage))).toMatchObject({
      kind: "manual",
      reason,
    });
    expect(checkForUpdate).toHaveBeenCalledOnce();
    expect(tab.scheduleReload).not.toHaveBeenCalled();
  });

  it("reloads a missing asset without consulting the deployment check", async () => {
    const checkForUpdate = vi.fn(async () => true);
    const tab = session({ checkForUpdate });
    expect((await tab.open().recover(new TypeError(staleMessage))).kind).toBe("reloaded");
    expect(checkForUpdate).not.toHaveBeenCalled();
  });

  it("ignores lookbehind syntax failures instead of reloading the same bytes", async () => {
    const tab = session();
    expect(await tab.open().recover(lookbehind)).toMatchObject({
      kind: "ignored",
      reason: "unsupported-browser",
    });
    expect(tab.scheduleReload).not.toHaveBeenCalled();
    expect(tab.notifyManual).not.toHaveBeenCalled();
  });

  it("never cancels the preload event, so rejected imports stay rejected", async () => {
    const target = new EventTarget();
    vi.stubGlobal("window", target);
    const tab = session();
    const controller = tab.open();
    const dispose = controller.install();
    try {
      const event = Object.assign(new Event("vite:preloadError", { cancelable: true }), {
        payload: new TypeError(staleMessage),
      });
      const preventDefault = vi.spyOn(event, "preventDefault");
      target.dispatchEvent(event);
      await vi.waitFor(() => expect(tab.scheduleReload).toHaveBeenCalledOnce());
      expect(preventDefault).not.toHaveBeenCalled();
      expect(event.defaultPrevented).toBe(false);
    } finally {
      dispose();
      vi.unstubAllGlobals();
    }
  });
});
