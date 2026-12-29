import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { BUILT_IN_COLORS, DEFAULT_THEME_COLOR } from "../src/lib/themes/builtins/colors";
import { BUILT_IN_REVISION, composeBuiltInTheme } from "../src/lib/themes/builtins/compose";
import { defaultTheme } from "../src/lib/themes/builtins/default";
import { BUILT_IN_STYLES, DEFAULT_THEME_STYLE } from "../src/lib/themes/builtins/styles";
import { resolveDefaultTheme } from "../src/lib/themes/default-theme";
import {
  WebThemeRuntime,
  type ThemeRuntimeLoaders,
  type ThemeScope,
} from "../src/lib/themes/runtime";

function fakeScope(): ThemeScope & {
  attributes: Map<string, string>;
  properties: Map<string, string>;
} {
  const attributes = new Map<string, string>();
  const properties = new Map<string, string>();
  return {
    attributes,
    properties,
    style: {
      setProperty: (name, value) => properties.set(name, value),
      removeProperty: (name) => properties.delete(name),
    },
    setAttribute: (name, value) => attributes.set(name, value),
    removeAttribute: (name) => attributes.delete(name),
    getAttribute: (name) => attributes.get(name) ?? null,
  };
}

function noopLoaders(): ThemeRuntimeLoaders {
  return {
    stageFonts: async () => ({ release: () => undefined }),
    loadAssets: async () => undefined,
    loadIconPack: async () => undefined,
    setBrowserSurface: () => () => undefined,
  };
}

function reverseKeysDeep<T>(value: T): T {
  if (Array.isArray(value)) return value.map(reverseKeysDeep) as T;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).reverse();
    return Object.fromEntries(entries.map(([k, v]) => [k, reverseKeysDeep(v)])) as T;
  }
  return value;
}

describe("default built-in theme and runtime fast path", () => {
  test("defaultTheme stays identical to composeBuiltInTheme('dither', 'orange')", () => {
    const dither = BUILT_IN_STYLES.find((style) => style.id === DEFAULT_THEME_STYLE)!;
    const orange = BUILT_IN_COLORS.find((color) => color.id === DEFAULT_THEME_COLOR)!;
    expect(defaultTheme).toEqual(composeBuiltInTheme(dither, orange));
    expect(BUILT_IN_REVISION).toBe("builtin-v1");
  });

  test("builtins/default.ts does not pull the full styles or colors catalogues", () => {
    const source = readFileSync(
      new URL("../src/lib/themes/builtins/default.ts", import.meta.url),
      "utf8",
    );
    expect(source).not.toMatch(/from\s+["']\.\/styles\.js["']/);
    expect(source).not.toMatch(/from\s+["']\.\/colors\.js["']/);
  });

  test("WebThemeRuntime applies exact and key-reordered copies of defaultTheme without fallback", async () => {
    const runtime = new WebThemeRuntime(noopLoaders());

    for (const scheme of ["light", "dark"] as const) {
      const exactScope = fakeScope();
      const resolved = resolveDefaultTheme(scheme);
      expect(await runtime.apply(resolved, exactScope)).toBe(true);
      expect(exactScope.getAttribute("data-theme-fallback")).toBeNull();
      expect(exactScope.getAttribute("data-theme-id")).toBe("dither-orange");

      const reorderedScope = fakeScope();
      const reordered = {
        ...resolveDefaultTheme(scheme),
        manifest: reverseKeysDeep(resolveDefaultTheme(scheme).manifest),
      };
      expect(await runtime.apply(reordered, reorderedScope)).toBe(true);
      expect(reorderedScope.getAttribute("data-theme-fallback")).toBeNull();
      expect(reorderedScope.getAttribute("data-theme-id")).toBe("dither-orange");
    }
  });

  test("WebThemeRuntime rejects tampered copies of defaultTheme", async () => {
    const runtime = new WebThemeRuntime(noopLoaders());
    const scope = fakeScope();
    const tampered = resolveDefaultTheme("light");
    tampered.manifest.colors.ink = tampered.manifest.colors.canvas;

    expect(await runtime.apply(tampered, scope)).toBe(true);
    expect(scope.getAttribute("data-theme-fallback")).toBe("invalid-manifest");
  });
});
