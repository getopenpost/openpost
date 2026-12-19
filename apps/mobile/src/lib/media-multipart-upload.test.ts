import { expect, mock, test } from "bun:test";
import { createRequire } from "node:module";
import type { Api } from "./api/client";

mock.module("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => undefined,
  deleteItemAsync: async () => undefined,
}));
const { uploadMultipartFile } = await import("./media-multipart-upload");

type Put = { url: string; headers: Record<string, string>; body: number[] };

function setup(
  options: {
    partSize?: number;
    size?: number;
    maxParts?: number;
    respond?: (put: Put, call: number) => number | Error;
  } = {},
) {
  const size = options.size ?? 10;
  const partSize = options.partSize ?? 4;
  const partCount = Math.ceil(size / partSize);
  const file = Uint8Array.from({ length: size }, (_, i) => i + 1);
  const reads: [number, number][] = [];
  const puts: Put[] = [];
  const signCalls: number[][] = [];
  const paths: string[] = [];
  const calls = new Map<number, number>();
  let signVersion = 0;
  const client = {
    POST: async (path: string, init: { body: { part_numbers?: number[] } }) => {
      paths.push(path);
      if (path.endsWith("/parts")) {
        const numbers = init.body.part_numbers!;
        signCalls.push(numbers);
        signVersion++;
        return {
          data: {
            parts: numbers.map((n) => ({
              part_number: n,
              method: "PUT",
              url: `https://bucket.invalid/p${n}?v=${signVersion}`,
              headers: { "Content-Length": "x", Host: "bucket.invalid", "x-amz-meta": "m" },
              size: 0,
              expires_at: "",
            })),
          },
          response: new Response(),
        };
      }
      return { data: undefined, error: undefined, response: new Response(null, { status: 204 }) };
    },
  } as unknown as Api;
  const run = (extra: { signal?: AbortSignal; onProgress?: (f: number) => void } = {}) =>
    uploadMultipartFile({
      client,
      workspaceId: "ws",
      sessionId: "media",
      fileUri: "file:///v.mp4",
      size,
      plan: {
        part_size: partSize,
        part_count: partCount,
        max_parts_per_request: options.maxParts ?? 100,
      },
      readPart: async (_uri, start, length) => {
        reads.push([start, length]);
        return file.slice(start, start + length);
      },
      putPart: async (url, init) => {
        const put = { url, headers: init.headers, body: [...init.body] };
        puts.push(put);
        const n = Number(new URL(url).pathname.slice(2));
        const call = (calls.get(n) ?? 0) + 1;
        calls.set(n, call);
        const result = options.respond?.(put, call) ?? 200;
        if (result instanceof Error) throw result;
        return { status: result };
      },
      sleep: async () => undefined,
      ...extra,
    });
  return { run, reads, puts, signCalls, paths };
}

const byPart = (puts: Put[]) =>
  [...puts].sort((a, b) => a.url.localeCompare(b.url)).map((p) => p.body);

test("uploads all parts with React Native's AbortController", async () => {
  const nativeRequire = createRequire(import.meta.resolve("react-native/package.json"));
  const original = globalThis.AbortController;
  // Bun substitutes its own controller for the bare package name.
  globalThis.AbortController = nativeRequire(
    "abort-controller/dist/abort-controller.js",
  ).AbortController;
  try {
    const t = setup();
    const progress: number[] = [];
    await t.run({ onProgress: (fraction) => progress.push(fraction) });
    expect(progress).toEqual([0.4, 0.8, 1]);
  } finally {
    globalThis.AbortController = original;
  }
});

test("uploads each part's exact byte range without auth headers", async () => {
  const t = setup();
  const progress: number[] = [];
  await t.run({ onProgress: (f) => progress.push(f) });
  expect(t.reads.sort((a, b) => a[0] - b[0])).toEqual([
    [0, 4],
    [4, 4],
    [8, 2],
  ]);
  expect(byPart(t.puts)).toEqual([
    [1, 2, 3, 4],
    [5, 6, 7, 8],
    [9, 10],
  ]);
  for (const put of t.puts) {
    expect(put.headers).toEqual({ "x-amz-meta": "m" });
    expect(Object.keys(put.headers).map((k) => k.toLowerCase())).not.toContain("authorization");
  }
  expect(progress.at(-1)).toBe(1);
  expect(t.paths).not.toContain("/media/upload-session/{id}/abort");
});

test("retries a transient 503 and a network error", async () => {
  const t = setup({
    respond: (put, call) =>
      put.url.includes("/p1") && call === 1
        ? 503
        : put.url.includes("/p2") && call === 1
          ? new TypeError("Network request failed")
          : 200,
  });
  await t.run();
  expect(t.puts.filter((p) => p.url.includes("/p1")).length).toBe(2);
  expect(t.puts.filter((p) => p.url.includes("/p2")).length).toBe(2);
  expect(t.paths).not.toContain("/media/upload-session/{id}/abort");
});

test("re-signs a part after 403 then retries", async () => {
  const t = setup({ size: 4, respond: (_put, call) => (call === 1 ? 403 : 200) });
  await t.run();
  expect(t.signCalls).toEqual([[1], [1]]);
  expect(t.puts.map((p) => p.url.split("?")[1])).toEqual(["v=1", "v=2"]);
});

test("aborts the session on a fatal status and rethrows", async () => {
  const t = setup({ respond: (put) => (put.url.includes("/p2") ? 400 : 200) });
  await expect(t.run()).rejects.toThrow("Upload failed (400)");
  expect(t.paths.at(-1)).toBe("/media/upload-session/{id}/abort");
});

test("gives up after three retries and aborts", async () => {
  const t = setup({ size: 4, respond: () => 503 });
  await expect(t.run()).rejects.toThrow("Upload failed (503)");
  expect(t.puts.length).toBe(4);
  expect(t.paths.at(-1)).toBe("/media/upload-session/{id}/abort");
});

test("signs lazily in batches of max_parts_per_request", async () => {
  const t = setup({ size: 10, partSize: 1, maxParts: 4 });
  await t.run();
  expect(t.signCalls.flat().sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  expect(Math.max(...t.signCalls.map((c) => c.length))).toBe(4);
  expect(t.signCalls[0]).toEqual([1, 2, 3, 4]);
});

test("cancellation aborts the session and rethrows the abort", async () => {
  const controller = new AbortController();
  const t = setup();
  controller.abort(new DOMException("cancelled", "AbortError"));
  await expect(t.run({ signal: controller.signal })).rejects.toThrow("cancelled");
  expect(t.puts.length).toBe(0);
  expect(t.paths.at(-1)).toBe("/media/upload-session/{id}/abort");
});

test("cancellation wins when the final PUT still returns success", async () => {
  const controller = new AbortController();
  const progress = mock();
  const t = setup({
    size: 4,
    respond: () => {
      controller.abort(new DOMException("cancelled", "AbortError"));
      return 200;
    },
  });
  await expect(t.run({ signal: controller.signal, onProgress: progress })).rejects.toThrow(
    "cancelled",
  );
  expect(progress).not.toHaveBeenCalled();
  expect(t.paths.at(-1)).toBe("/media/upload-session/{id}/abort");
});
