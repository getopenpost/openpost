import { describe, expect, test } from "bun:test";
import { deflateRawSync } from "node:zlib";
import { defaultTheme } from "../src/lib/themes/builtins/default";
import {
  readThemeCode,
  readThemeFile,
  writeThemeCode,
  writeThemeFile,
  type ThemeFileProblem,
} from "../src/lib/themes/transfer";
import type { ThemeManifest } from "../src/lib/themes/contracts";

const woff2 = btoa("wOF2 pretend font bytes");

function problemOf(read: () => unknown): Promise<ThemeFileProblem | "accepted"> {
  return Promise.resolve()
    .then(read)
    .then(
      () => "accepted" as const,
      (error: { problem: ThemeFileProblem }) => error.problem,
    );
}

function withFont(): ThemeManifest {
  const theme = structuredClone(defaultTheme);
  theme.fonts = [
    {
      id: "brand-regular",
      family: "Brand Sans",
      sourceUrl: "asset:brand-regular",
      format: "woff2",
      weight: 400,
      style: "normal",
      display: "swap",
    },
  ];
  for (const scheme of Object.values(theme.schemes))
    scheme.typography.body = { ...scheme.typography.body, family: "Brand Sans", weight: 400 };
  return theme;
}

describe("theme files", () => {
  test("a theme survives a file and a link unchanged", async () => {
    const theme = { ...structuredClone(defaultTheme), name: "Café azul ☕" };
    expect(readThemeFile(writeThemeFile({ theme, fonts: [] }))).toEqual({ theme, fonts: [] });
    const code = await writeThemeCode(theme);
    expect(encodeURIComponent(code)).toBe(code);
    expect(code.length).toBeLessThan(8000);
    expect((await readThemeCode(code)).theme).toEqual(theme);
  });

  test("a file carries its own fonts and leaves out files the theme dropped", () => {
    const theme = withFont();
    const file = { theme, fonts: [{ id: "brand-regular", data: woff2 }] };
    expect(readThemeFile(writeThemeFile(file))).toEqual(file);
    const dropped = writeThemeFile({ theme: defaultTheme, fonts: file.fonts });
    expect(readThemeFile(dropped).fonts).toEqual([]);
  });

  test("a manifest exported by the app before theme files still opens", () => {
    expect(readThemeFile(JSON.stringify(defaultTheme)).theme).toEqual(defaultTheme);
  });

  test.each([
    ["text that is not JSON", "hello", "not-a-theme"],
    ["some other JSON", '{"name":"package"}', "not-a-theme"],
    ["a later format", '{"format":"openpost-theme","version":2}', "newer-version"],
  ] as const)("refuses %s", async (_, text, problem) => {
    expect(await problemOf(() => readThemeFile(text))).toBe(problem);
  });

  test("refuses unsafe values, missing font faces and font files that are not fonts", async () => {
    const unsafe = structuredClone(defaultTheme);
    unsafe.schemes.light!.colors.canvas = "url(https://example.com/track)";
    expect(await problemOf(() => readThemeFile(writeThemeFile({ theme: unsafe, fonts: [] })))).toBe(
      "incomplete",
    );
    const faceless = { ...withFont(), fonts: [] };
    expect(
      await problemOf(() => readThemeFile(writeThemeFile({ theme: faceless, fonts: [] }))),
    ).toBe("incomplete");
    const script = { theme: withFont(), fonts: [{ id: "brand-regular", data: btoa("<script>") }] };
    expect(await problemOf(() => readThemeFile(writeThemeFile(script)))).toBe("incomplete");
  });

  test("points every resource at the theme's own files, whatever the file says", () => {
    const theme = withFont();
    theme.fonts[0]!.sourceUrl = "https://example.com/font.woff2";
    const read = readThemeFile(
      writeThemeFile({ theme, fonts: [{ id: "brand-regular", data: woff2 }] }),
    );
    expect(read.theme.fonts[0]!.sourceUrl).toBe("asset:brand-regular");
  });

  test("a small link cannot unpack into a huge document", async () => {
    const bomb = deflateRawSync(Buffer.alloc(20 * 1024 * 1024, 32)).toString("base64url");
    expect(bomb.length).toBeLessThan(64 * 1024);
    expect(await problemOf(() => readThemeCode(bomb))).toBe("too-large");
  });
});
