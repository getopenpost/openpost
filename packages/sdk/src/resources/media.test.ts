import { describe, expect, it, vi } from "vitest";
import { HttpClient } from "../client";
import { OpenPostError } from "../errors";
import { Media } from "./media";

const STORAGE = "https://storage.test";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

interface Harness {
  media: Media;
  fetch: ReturnType<typeof vi.fn>;
  parts: Map<number, string>;
  puts: Map<number, number>;
  putHeaders: Map<number, Record<string, string>>;
  signed: number[][];
  order: string[];
  completeBodies: unknown[];
}

function setup(
  options: {
    putStatus?: (part: number, attempt: number) => number | undefined;
    onPut?: (part: number) => void;
    // Answers complete with 202 this many times before the result.
    pendingCompletes?: number;
    onPending?: () => void;
  } = {},
): Harness {
  const h = {
    parts: new Map(),
    puts: new Map(),
    putHeaders: new Map(),
    signed: [],
    order: [],
    completeBodies: [],
  } as Omit<Harness, "media" | "fetch">;
  let pending = options.pendingCompletes ?? 0;
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    const u = new URL(url);
    if (u.origin === STORAGE) {
      const n = Number(u.searchParams.get("n"));
      const attempt = (h.puts.get(n) ?? 0) + 1;
      h.puts.set(n, attempt);
      h.putHeaders.set(n, init.headers as Record<string, string>);
      options.onPut?.(n);
      init.signal?.throwIfAborted();
      const status = options.putStatus?.(n, attempt);
      if (status) return new Response("", { status });
      h.parts.set(n, await new Response(init.body as BodyInit).text());
      return new Response("", { status: 200 });
    }
    const body = JSON.parse(String(init.body ?? "{}"));
    switch (u.pathname) {
      case "/api/v1/media/upload-session":
        expect(body.accept_multipart).toBe(true);
        return json({
          media_id: "m1",
          deduped: false,
          complete_url: "/api/v1/media/upload-session/s/complete",
          upload: {
            mode: "multipart",
            method: "POST",
            url: "/api/v1/media/upload-session/s/parts",
            headers: {},
            multipart: {
              part_size: 4,
              part_count: 3,
              parts_url: "/api/v1/media/upload-session/s/parts",
              abort_url: "/api/v1/media/upload-session/s/abort",
              max_parts_per_request: 2,
            },
          },
        });
      case "/api/v1/media/upload-session/s/parts":
        expect(body.part_numbers.length).toBeLessThanOrEqual(2);
        h.signed.push(body.part_numbers);
        return json({
          parts: body.part_numbers.map((n: number) => ({
            part_number: n,
            method: "PUT",
            url: `${STORAGE}/put?n=${n}`,
            headers: { "X-Signed": "yes" },
          })),
        });
      case "/api/v1/media/upload-session/s/abort":
        h.order.push("abort");
        return new Response(null, { status: 204 });
      case "/api/v1/media/upload-session/s/complete":
        h.completeBodies.push(body);
        if (pending > 0) {
          pending--;
          options.onPending?.();
          return new Response(JSON.stringify({ id: "m1", processing_status: "verifying" }), {
            status: 202,
            headers: { "Content-Type": "application/json", "Retry-After": "0" },
          });
        }
        h.order.push(`complete after ${h.parts.size} parts`);
        return json({ id: "m1", mime_type: "text/plain", url: "/media/m1", size: 10 });
    }
    throw new Error(`unexpected ${url}`);
  });
  const http = new HttpClient({ baseUrl: "https://api.test", token: "tok", fetch: fetch as never });
  return { ...h, media: new Media(http), fetch };
}

const upload = (h: Harness, extra: object = {}) =>
  h.media.upload({
    workspaceId: "ws",
    file: new TextEncoder().encode("0123456789"),
    filename: "a.txt",
    mimeType: "text/plain",
    ...extra,
  });

describe("media.upload multipart", () => {
  it("uploads exact part ranges without credentials, retries 503, re-signs on 403, then completes", async () => {
    const h = setup({
      putStatus: (n, attempt) =>
        attempt === 1 ? (n === 1 ? 503 : n === 2 ? 403 : undefined) : undefined,
    });
    const progress: number[] = [];
    const result = await upload(h, { onProgress: (f: number) => progress.push(f) });
    expect(result.id).toBe("m1");
    expect([...h.parts.entries()].sort()).toEqual([
      [1, "0123"],
      [2, "4567"],
      [3, "89"],
    ]);
    for (const headers of h.putHeaders.values()) {
      expect(headers["Authorization"]).toBeUndefined();
      expect(headers["X-Signed"]).toBe("yes");
    }
    expect(h.puts.get(1)).toBe(2);
    expect(h.puts.get(2)).toBe(2);
    expect(h.signed).toContainEqual([2]);
    expect(h.order).toEqual(["complete after 3 parts"]);
    expect(Math.max(...progress)).toBe(1);
  });

  it("slices Blob and ArrayBuffer inputs", async () => {
    for (const file of [new Blob(["0123456789"]), new TextEncoder().encode("0123456789").buffer]) {
      const h = setup();
      await h.media.upload({ workspaceId: "ws", file, filename: "a", mimeType: "text/plain" });
      expect(h.parts.get(3)).toBeDefined();
    }
  });

  it("aborts the session and does not retry a fatal failure", async () => {
    const h = setup({ putStatus: (n) => (n === 2 ? 400 : undefined) });
    const error = await upload(h).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(OpenPostError);
    expect((error as OpenPostError).status).toBe(400);
    expect(h.puts.get(2)).toBe(1);
    expect(h.order).toEqual(["abort"]);
  });

  it("aborts the session when cancelled", async () => {
    const controller = new AbortController();
    const h = setup({ onPut: () => controller.abort(new Error("stop")) });
    const error = await upload(h, { signal: controller.signal }).catch((e: unknown) => e);
    expect((error as Error).message).toBe("stop");
    expect(h.order).toEqual(["abort"]);
  });

  it("calls complete again while the server verifies the upload", async () => {
    const h = setup({ pendingCompletes: 2 });
    const result = await upload(h);
    expect(result.id).toBe("m1");
    expect(result.size).toBe(10);
    expect(h.completeBodies).toEqual(Array(3).fill({ workspace_id: "ws", accept_pending: true }));
  });

  it("stops waiting for verification when cancelled", async () => {
    const controller = new AbortController();
    const h = setup({ pendingCompletes: 5, onPending: () => controller.abort(new Error("stop")) });
    const error = await upload(h, { signal: controller.signal }).catch((e: unknown) => e);
    expect((error as Error).message).toBe("stop");
    expect(h.completeBodies).toHaveLength(1);
  });
});

it("skips session creation when already cancelled", async () => {
  const h = setup();
  const stop = new Error("stop");
  await expect(upload(h, { signal: AbortSignal.abort(stop) })).rejects.toBe(stop);
  expect(h.fetch).not.toHaveBeenCalled();
});

it("forwards cancellation to an in-flight signing request and aborts the reserved session", async () => {
  const controller = new AbortController();
  const h = setup();
  const stop = new Error("stop");
  h.fetch.mockImplementationOnce(async () =>
    json({
      media_id: "m",
      deduped: false,
      complete_url: "/complete",
      upload: {
        mode: "multipart",
        url: "/parts",
        method: "POST",
        multipart: {
          part_count: 1,
          part_size: 10,
          parts_url: "/parts",
          abort_url: "/api/v1/media/upload-session/s/abort",
          max_parts_per_request: 1,
        },
      },
    }),
  );
  let aborted = false;
  h.fetch.mockImplementationOnce(async (_url: string, init: RequestInit) => {
    controller.abort(stop);
    aborted = Boolean(init.signal?.aborted);
    return json({ parts: [] });
  });
  await expect(upload(h, { signal: controller.signal })).rejects.toBe(stop);
  expect(h.order).toEqual(["abort"]);
  expect(aborted).toBe(true);
});

it("does not retry a payload rejected by storage", async () => {
  const h = setup({ putStatus: () => 413 });
  await expect(upload(h)).rejects.toMatchObject({ status: 413 });
  expect(h.puts.get(1)).toBe(1);
  expect(h.order).toEqual(["abort"]);
});
