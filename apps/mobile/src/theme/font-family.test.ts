import { describe, expect, test } from "bun:test";

import { nativeThemeRuntimeFontFamily } from "./font-family";

describe("native theme font families", () => {
  test("maps each resource ID to one stable, distinct, React Native-usable name", () => {
    expect(nativeThemeRuntimeFontFamily("font-1")).toBe(nativeThemeRuntimeFontFamily("font-1"));
    expect(nativeThemeRuntimeFontFamily("font-1")).not.toBe(nativeThemeRuntimeFontFamily("font-2"));
    // Distinct resource IDs that normalize to the same readable part must not
    // share a family, or one organization's face replaces another's.
    expect(nativeThemeRuntimeFontFamily("font/1")).not.toBe(nativeThemeRuntimeFontFamily("font-1"));
    // Expo registers and looks up the family by this name, so it must stay
    // ASCII-safe and bounded.
    for (const name of [
      nativeThemeRuntimeFontFamily("font-1"),
      nativeThemeRuntimeFontFamily(`${"ø".repeat(80)}一`),
    ]) {
      expect(name).toMatch(/^[A-Za-z0-9_]+$/);
      expect(name.length).toBeLessThanOrEqual(64);
    }
  });

  test("keeps distinct resource IDs distinct even when their readable parts collide", () => {
    const first = nativeThemeRuntimeFontFamily(`${"ø".repeat(80)}一`);
    const second = nativeThemeRuntimeFontFamily(`${"ø".repeat(80)}二`);

    expect(first).not.toBe(second);
  });
});
