import { describe, expect, test } from "vitest";
import { resolveBuiltInTheme } from "../src/lib/themes/builtins";
import {
  createThemeFontPlan,
  stageThemeFontPlan,
  themeFontEnvironmentForDocument,
} from "../src/lib/themes/font-stage";
import {
  WebThemeRuntime,
  createBrowserThemeRuntimeLoaders,
  type ThemeScope,
} from "../src/lib/themes/runtime";

class FakeFontFace {
  readonly family: string;
  readonly source: string;
  readonly descriptors?: FontFaceDescriptors;

  constructor(family: string, source: string, descriptors?: FontFaceDescriptors) {
    this.family = family;
    this.source = source;
    this.descriptors = descriptors;
  }

  async load(): Promise<this> {
    return this;
  }
}

function fakeDocument(events: string[], loadedFamilies: Set<string>): Document {
  const fonts = {
    load: async (spec: string) => {
      events.push(`fonts.load:${spec}`);
      const match = spec.match(/"([^"]+)"$/);
      const family = match?.[1] ?? "";
      return loadedFamilies.has(family) ? ([{ family }] as unknown as FontFace[]) : [];
    },
    add: () => undefined,
    delete: () => true,
  };
  return {
    defaultView: { FontFace: FakeFontFace },
    fonts,
    querySelector: () => null,
    createElement: () => ({ name: "", content: "", remove: () => undefined }),
    head: { append: () => undefined },
  } as unknown as Document;
}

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

describe("themeFontEnvironmentForDocument bundled stylesheet loading", () => {
  test("loads a non-default bundled font stylesheet once before document.fonts.load", async () => {
    const events: string[] = [];
    const loadedFamilies = new Set<string>(["Geist Mono Variable"]);
    const doc = fakeDocument(events, loadedFamilies);
    const stylesheetCalls: string[] = [];

    const environment = themeFontEnvironmentForDocument(
      doc,
      FakeFontFace as unknown as typeof FontFace,
      async (family) => {
        stylesheetCalls.push(family);
        events.push(`stylesheet:${family}`);
        loadedFamilies.add(family);
      },
    )!;

    // Flat uses Inter Variable across multiple weights (400, 500, 600) and Geist Mono Variable.
    const plan = createThemeFontPlan(resolveBuiltInTheme("flat-blue", "light"))!;
    await stageThemeFontPlan(plan, environment);

    expect(stylesheetCalls.filter((family) => family === "Inter Variable")).toEqual([
      "Inter Variable",
    ]);
    const stylesheetIndex = events.indexOf("stylesheet:Inter Variable");
    const firstFontLoadIndex = events.findIndex(
      (entry) => entry.startsWith("fonts.load:normal ") && entry.endsWith('"Inter Variable"'),
    );
    expect(stylesheetIndex).toBeGreaterThanOrEqual(0);
    expect(firstFontLoadIndex).toBeGreaterThan(stylesheetIndex);
  });

  test("evicts failed stylesheet loads so a later attempt can retry and succeed", async () => {
    const events: string[] = [];
    const loadedFamilies = new Set<string>(["Geist Mono Variable"]);
    const doc = fakeDocument(events, loadedFamilies);
    let attempts = 0;

    const environment = themeFontEnvironmentForDocument(
      doc,
      FakeFontFace as unknown as typeof FontFace,
      async (family) => {
        if (family === "Source Serif 4 Variable") {
          attempts += 1;
          if (attempts === 1) throw new Error("network hiccup");
        }
        loadedFamilies.add(family);
      },
    )!;

    const plan = createThemeFontPlan(resolveBuiltInTheme("editorial-orange", "light"))!;
    await expect(stageThemeFontPlan(plan, environment)).rejects.toThrow("network hiccup");
    await expect(stageThemeFontPlan(plan, environment)).resolves.toBeDefined();
    expect(attempts).toBe(2);
  });

  test("createBrowserThemeRuntimeLoaders threads loadBundledStylesheet into WebThemeRuntime", async () => {
    const events: string[] = [];
    const loadedFamilies = new Set<string>(["Geist Variable", "Geist Mono Variable"]);
    const doc = fakeDocument(events, loadedFamilies);
    const loadedStylesheets: string[] = [];

    const loaders = createBrowserThemeRuntimeLoaders(doc, {
      loadBundledStylesheet: async (family) => {
        loadedStylesheets.push(family);
        events.push(`stylesheet:${family}`);
        loadedFamilies.add(family);
      },
    });
    const runtime = new WebThemeRuntime({
      ...loaders,
      loadIconPack: async () => undefined,
      loadAssets: async () => undefined,
    });
    const scope = fakeScope();

    expect(await runtime.apply(resolveBuiltInTheme("editorial-orange", "light"), scope)).toBe(true);
    expect(scope.getAttribute("data-theme-id")).toBe("editorial-orange");
    expect(scope.getAttribute("data-theme-fallback")).toBeNull();
    expect(loadedStylesheets).toContain("Source Serif 4 Variable");
    expect(loadedStylesheets).toContain("Inter Variable");

    // Reapplying a theme with the same fonts reuses the cached stylesheet load.
    expect(await runtime.apply(resolveBuiltInTheme("flat-blue", "light"), scope)).toBe(true);
    expect(loadedStylesheets.filter((family) => family === "Inter Variable")).toHaveLength(1);
  });
});
