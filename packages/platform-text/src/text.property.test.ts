/// <reference types="node" />
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { unicode15Graphemes } from "./graphemes";
import { PLATFORM_LIMITS, countPlatformText, countUTF8Bytes } from "./index";

// The same cases on every run. OPENPOST_PBT_SEED=<n> explores others.
const settings = {
  seed: Number(process.env.OPENPOST_PBT_SEED) || 0x5eed1234,
  numRuns: 150,
};

const text = fc.string({
  unit: fc.oneof(
    fc.constantFrom("\u200d", "\ufe0f", "\u20e3", "\u0301", "\u0308", "\r", "\n", "\ufeff"),
    fc.constantFrom("🚀", "🏽", "🇵", "🇹", "👩", "✨", "1", "é", "日", "ㄱ", "ᄀ", "ᅡ", "क", "्"),
    fc.constantFrom("@a@b.social", "https://a.example/b", "openpo.st", ".", " "),
    fc.string({ unit: "binary", minLength: 1, maxLength: 1 }),
  ),
  maxLength: 16,
});
const clusters = (value: string) => [...unicode15Graphemes(value)];

describe("graphemes", () => {
  it("cuts text into nonempty clusters that join back to it", async () => {
    await fc.assert(
      fc.property(text, (value) => {
        const parts = clusters(value);
        expect(parts.join("")).toBe(value);
        expect(parts).not.toContain("");
      }),
      settings,
    );
  });

  it("counts a Threads post between its characters and its UTF-8 bytes", async () => {
    await fc.assert(
      fc.property(text, (value) => {
        const count = countPlatformText("threads", value);
        expect(count).toBeGreaterThanOrEqual(clusters(value).length);
        expect(count).toBeLessThanOrEqual(countUTF8Bytes(value));
      }),
      settings,
    );
  });
});

describe("platform counts", () => {
  it.each(Object.keys(PLATFORM_LIMITS))("counts nothing in an empty %s post", (platform) => {
    expect(countPlatformText(platform, "")).toBe(0);
  });

  it("counts composed and decomposed X text alike", async () => {
    await fc.assert(
      fc.property(text, (value) => {
        const count = countPlatformText("x", value);
        expect(countPlatformText("x", value.normalize("NFC"))).toBe(count);
        expect(countPlatformText("x", value.normalize("NFD"))).toBe(count);
      }),
      settings,
    );
  });
});

describe("links", () => {
  const word = fc.stringMatching(/^[a-z0-9]{1,8}$/);
  const host = fc
    .tuple(word, fc.constantFrom("com", "org", "st", "pt", "co.uk", "xn--p1ai", "한국"))
    .map((parts) => parts.join("."));
  const wrapped = fc
    .tuple(word, fc.constantFrom("()", "[]", "{}"))
    .map(([inside, [open, close]]) => `${open}${inside}${close}`);
  const path = fc
    .array(fc.oneof(word, wrapped, fc.constantFrom("it's-", "a.b-", "?q=", "#", "%20", "é")), {
      maxLength: 6,
    })
    .map((parts) => parts.join("").replace(/[-?]$/, ""));
  const ending = fc.constantFrom("", ".", ",", "!", "?", ";", ":", "…", "。", "'", ")", "]", "}");
  const link = fc.tuple(fc.constantFrom("http", "https", "HTTPS"), host, path);

  it.each(["x", "mastodon"])(
    "counts any %s link as 23, without the mark after it",
    async (platform) => {
      await fc.assert(
        fc.property(link, ending, ([scheme, name, tail], mark) => {
          const plain = countPlatformText(platform, `See ${mark}`);
          const linked = `See ${scheme}://${name}/${tail}${mark}`;
          expect(countPlatformText(platform, linked)).toBe(plain + 23);
        }),
        settings,
      );
    },
  );

  it("counts a bare X domain as a link, with its port and path", async () => {
    await fc.assert(
      fc.property(host, fc.option(fc.nat(65_535)), path, ending, (name, port, tail, mark) => {
        const value = `See ${name}${port === null ? "" : `:${port}`}/${tail}${mark}`;
        expect(countPlatformText("x", value)).toBe(countPlatformText("x", `See ${mark}`) + 23);
      }),
      settings,
    );
  });

  it("counts a www. link right after a mark that opens no other bare domain", async () => {
    const opening = fc.constantFrom("_", "@", "__", "@@", "word_", "日_", "*_");
    await fc.assert(
      fc.property(opening, host, path, (mark, name, tail) => {
        const value = `See ${mark}www.${name}/${tail}`;
        expect(countPlatformText("x", value)).toBe(countPlatformText("x", `See ${mark}`) + 23);
      }),
      settings,
    );
  });

  it("counts a name as written when it ends in no top-level domain", async () => {
    const ending = fc.constantFrom("txt", "js", "json", "tsx", "yaml", "Then", "webp", "com1");
    await fc.assert(
      fc.property(word, ending, (name, extension) => {
        const value = `check ${name}.${extension} now`;
        expect(countPlatformText("x", value)).toBe(value.length);
      }),
      settings,
    );
  });

  it("leaves addresses that are not web links as written on Mastodon", async () => {
    const scheme = fc.constantFrom("ftp", "sftp", "ssh", "git", "ws", "gemini", "obsidian");
    await fc.assert(
      fc.property(scheme, host, path, (name, address, tail) => {
        const value = `${name}://${address}/${tail}`;
        expect(countPlatformText("mastodon", value)).toBe(clusters(value).length);
      }),
      settings,
    );
  });

  // CPU time, so a busy machine cannot fail this. Starting over at each
  // character takes seconds here; one pass takes a few milliseconds.
  it.each([
    ["dotted", "a.".repeat(25_000), 50_000],
    ["hyphenated", "a-".repeat(25_000), 50_000],
    ["www. after each mark", "_www.".repeat(10_000), 50_000],
    ["joined emoji", "👩\u200d".repeat(25_000), 1],
    ["open brackets after a link", `https://example.com/${"(".repeat(25_000)}`, 25_023],
  ])("stays linear on long text: %s", (_name, value, expected) => {
    const started = process.cpuUsage();
    expect(countPlatformText("mastodon", value)).toBe(expected);
    countPlatformText("x", value);
    const { user, system } = process.cpuUsage(started);
    expect((user + system) / 1000).toBeLessThan(1_000);
  });
});
