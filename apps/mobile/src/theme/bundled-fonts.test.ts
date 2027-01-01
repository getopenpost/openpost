import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";

import builtIns from "../../../server/internal/services/themes/builtins.v1.json";
import app from "../../app.json";
import { bundledFontFamily } from "./bundled-fonts";

interface FontPlugin {
  ios: { fonts: string[] };
  android: { fonts: { fontFamily: string; fontDefinitions: { path: string }[] }[] };
}

const root = join(import.meta.dir, "../..");

test("the fonts of every built-in theme ship with the app on both platforms", () => {
  const plugin = app.expo.plugins.find((entry) => Array.isArray(entry) && entry[0] === "expo-font");
  const { android, ios } = plugin?.[1] as FontPlugin;
  const families = new Set(
    [...JSON.stringify(builtIns).matchAll(/"family":"([^"]+)"/g)].map(([, family]) => family!),
  );
  // Only code uses it, and the phone shows none.
  families.delete("Geist Mono Variable");
  expect(families.size).toBeGreaterThan(0);
  for (const family of families) {
    const files = android.fonts.find((entry) => entry.fontFamily === bundledFontFamily(family));
    expect(files, family).toBeDefined();
    for (const { path } of files!.fontDefinitions) {
      expect(existsSync(join(root, path)), path).toBe(true);
      expect(ios.fonts).toContain(path);
    }
  }
});
