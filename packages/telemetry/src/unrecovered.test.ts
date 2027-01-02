import { expect, it, vi } from "vitest";
import { captureIfUnrecovered } from "./unrecovered";

it("does not report an import error when the page has a scheduled recovery reload", async () => {
  const capture = vi.fn();
  const error = new TypeError("Failed to fetch dynamically imported module");
  await captureIfUnrecovered(
    error,
    async () => ({ kind: "reloaded", assetPath: null, attempt: 1 }),
    capture,
  );
  expect(capture).not.toHaveBeenCalled();
});

it("reports import errors that need a manual retry", async () => {
  const capture = vi.fn();
  const error = new TypeError("Importing a module script failed.");
  await captureIfUnrecovered(
    error,
    async () => ({ kind: "manual", assetPath: null, reason: "same-build", probeStatus: null }),
    capture,
  );
  expect(capture).toHaveBeenCalledExactlyOnceWith(error);
});

it("does not report a page that could not load without a connection", async () => {
  const capture = vi.fn();
  await captureIfUnrecovered(
    new TypeError("Failed to fetch dynamically imported module"),
    async () => ({ kind: "manual", assetPath: null, reason: "offline", probeStatus: null }),
    capture,
  );
  expect(capture).not.toHaveBeenCalled();
});

it("reports every other error at once, without asking for a recovery", () => {
  const capture = vi.fn();
  const recover = vi.fn();
  const error = new TypeError("Canvas failed");
  void captureIfUnrecovered(error, recover, capture);
  expect(capture).toHaveBeenCalledExactlyOnceWith(error);
  expect(recover).not.toHaveBeenCalled();
});
