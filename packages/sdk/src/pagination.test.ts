import { describe, expect, it, vi } from "vitest";
import { iterateOffsetPages, OpenPostError } from "./index";

describe("iterateOffsetPages", () => {
  it("collects every item across pages", async () => {
    const seen: number[] = [];
    for await (const item of iterateOffsetPages(
      async (offset, limit) => [1, 2, 3, 4, 5].slice(offset, offset + limit),
      { limit: 2 },
    )) {
      seen.push(item);
    }
    expect(seen).toEqual([1, 2, 3, 4, 5]);
  });

  it("stops at the first empty page", async () => {
    let calls = 0;
    const seen: number[] = [];
    for await (const item of iterateOffsetPages(async () => {
      calls += 1;
      return [];
    }, {})) {
      seen.push(item);
    }
    expect(seen).toEqual([]);
    expect(calls).toBe(1);
  });

  it("fails fast when maxItems is exceeded", async () => {
    const error = await (async () => {
      try {
        for await (const _ of iterateOffsetPages(
          async (offset, limit) => [1, 2, 3, 4, 5].slice(offset, offset + limit),
          { limit: 2, maxItems: 3 },
        )) {
          // drain
        }
      } catch (error: unknown) {
        return error;
      }
      return null;
    })();
    expect(error).toBeInstanceOf(OpenPostError);
    expect((error as OpenPostError).code).toBe("validation");
  });

  it("fails fast when maxPages is exceeded", async () => {
    const offsets: number[] = [];
    const error = await (async () => {
      try {
        for await (const _ of iterateOffsetPages(
          async (offset) => {
            offsets.push(offset);
            return [1, 2];
          },
          { limit: 2, maxPages: 2 },
        )) {
          // drain: every page is full, so the walk never terminates alone
        }
      } catch (error: unknown) {
        return error;
      }
      return null;
    })();
    expect(offsets).toEqual([0, 2]);
    expect(error).toBeInstanceOf(OpenPostError);
    expect((error as OpenPostError).code).toBe("validation");
    expect((error as OpenPostError).message).toContain("Stopped after 2 pages");
  });

  it.each([
    { limit: Number.NaN },
    { limit: 1.5 },
    { maxPages: 1.5 },
    { maxItems: 1.5 },
    { maxItems: Number.MAX_SAFE_INTEGER + 1 },
  ])("rejects invalid counts %j before the first request", async (options) => {
    const fetchPage = vi.fn(async () => [1, 2]);
    const iterator = iterateOffsetPages(fetchPage, options);
    await expect(iterator.next()).rejects.toMatchObject({ code: "validation" });
    expect(fetchPage).not.toHaveBeenCalled();
  });
});
