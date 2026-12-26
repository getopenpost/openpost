import { describe, expect, test } from "bun:test";
import { applyThemeFonts, themeSchemeIsReadable } from "../src/lib/themes/builder";
import { defaultTheme } from "../src/lib/themes/builtins/default";
import { BUILT_IN_STYLES } from "../src/lib/themes/builtins/styles";
import { applyThemeColor, applyThemeRecipe } from "../src/lib/themes/recolor";
import { themeColorContrastRatio } from "../src/lib/themes/validation";

const light = (theme = defaultTheme) => theme.schemes.light!;

function contrast(theme: typeof defaultTheme, text: "actionPrimaryInk", fill: "actionPrimary") {
  const { colors } = light(theme);
  return themeColorContrastRatio(colors[text], colors[fill], colors.canvas)!;
}

describe("changing one color of a theme", () => {
  test("turns the text on a dark button dark when the button becomes pale", () => {
    const pale = applyThemeColor(defaultTheme, "light", "actionPrimary", "#ffe08a")!;
    const lightness = (color: string) => Number(/oklch\(([\d.]+)/.exec(color)![1]);

    expect(lightness(light(pale).colors.actionPrimary)).toBeGreaterThan(0.85);
    expect(lightness(light(pale).colors.actionPrimaryInk)).toBeLessThan(0.5);
    expect(contrast(pale, "actionPrimaryInk", "actionPrimary")).toBeGreaterThanOrEqual(4.5);
    expect(light(pale).colors.actionPrimaryHover).not.toBe(light(pale).colors.actionPrimary);
    expect(themeSchemeIsReadable(light(pale))).toBe(true);
  });

  test("leaves the other mode, unrelated colors and the given theme alone", () => {
    const before = structuredClone(defaultTheme);
    const next = applyThemeColor(defaultTheme, "light", "sidebar", "#e4ecff")!;

    expect(defaultTheme).toEqual(before);
    expect(next.schemes.dark).toEqual(defaultTheme.schemes.dark);
    expect(light(next).colors.canvas).toBe(light().colors.canvas);
    expect(light(next).colors.actionFocal).toBe(light().colors.actionFocal);
  });

  test("keeps a tinted delete button see-through", () => {
    const next = applyThemeColor(defaultTheme, "light", "actionDestructive", "#c2185b")!;
    expect(light(next).colors.actionDestructive).toMatch(/\/ 0\.12\)$/);
  });

  test("refuses a color no text can be read on in that mode", () => {
    expect(applyThemeColor(defaultTheme, "light", "canvas", "#000000")).toBeUndefined();
    expect(applyThemeColor(defaultTheme, "light", "canvas", "not a color")).toBeUndefined();
  });
});

test("every built-in style can wear dotted buttons", () => {
  for (const { schemes } of BUILT_IN_STYLES) {
    const next = applyThemeRecipe({ ...defaultTheme, schemes }, "button", "dither")!;
    for (const appearance of ["light", "dark"] as const) {
      expect(next.schemes[appearance]!.components.button).toBe("dither");
      expect(themeSchemeIsReadable(next.schemes[appearance]!)).toBe(true);
    }
  }
});

test("a title font that has one weight is used at that weight", () => {
  const next = applyThemeFonts(defaultTheme, { heading: "Anton" });
  expect(light(next).typography.title).toMatchObject({ family: "Anton", weight: 400 });
  expect(light(next).typography.body.weight).toBe(400);
});
