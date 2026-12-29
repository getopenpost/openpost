import { describe, expect, test } from "bun:test";
import { LruCache } from "./lru";

describe("LruCache", () => {
  test("evicts the least recently used entry and refreshes recency on get", () => {
    const cache = new LruCache<string, number>(3);
    cache.set("a", 1);
    cache.set("b", 2);
    cache.set("c", 3);

    // Promote "a" to most-recently-used; "b" becomes the oldest entry.
    expect(cache.get("a")).toBe(1);

    cache.set("d", 4);
    expect(cache.size).toBe(3);
    expect(cache.get("b")).toBeUndefined();
    expect(cache.get("a")).toBe(1);
    expect(cache.get("c")).toBe(3);
    expect(cache.get("d")).toBe(4);
  });

  test("updating an existing key does not evict another entry", () => {
    const cache = new LruCache<string, string>(2);
    cache.set("a", "first");
    cache.set("b", "second");
    cache.set("a", "updated");

    expect(cache.size).toBe(2);
    expect(cache.get("a")).toBe("updated");
    expect(cache.get("b")).toBe("second");

    // "a" was accessed before "b", so inserting "c" evicts "a".
    cache.set("c", "third");
    expect(cache.get("a")).toBeUndefined();
    expect(cache.get("b")).toBe("second");
    expect(cache.get("c")).toBe("third");
  });

  test("clamps minimum capacity to 1 and supports clear", () => {
    const cache = new LruCache<string, number>(0);
    cache.set("x", 1);
    cache.set("y", 2);
    expect(cache.size).toBe(1);
    expect(cache.get("x")).toBeUndefined();
    expect(cache.get("y")).toBe(2);

    cache.clear();
    expect(cache.size).toBe(0);
    expect(cache.get("y")).toBeUndefined();
  });
});
