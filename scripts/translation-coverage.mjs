import { readFile } from "node:fs/promises";
import path from "node:path";

/** Reads the web app's message catalogs, base locale first. */
export async function readCatalogs(root) {
  const webRoot = path.join(root, "apps/web");
  const settings = JSON.parse(
    await readFile(path.join(webRoot, "project.inlang", "settings.json"), "utf8"),
  );
  const entries = await Promise.all(
    settings.locales.map(async (locale) => {
      const content = await readFile(path.join(webRoot, "messages", `${locale}.json`), "utf8");
      return [locale, JSON.parse(content)];
    }),
  );
  const catalogs = new Map(entries);
  return { baseLocale: settings.baseLocale, catalogs };
}

/**
 * A message counts as translated when the locale has its own non-empty text.
 * Missing messages fall back to the base locale at runtime, and a copy of the
 * base text is still untranslated, so neither counts.
 */
export function translationCoverage(catalogs, baseLocale) {
  const base = catalogs.get(baseLocale);
  if (!base) throw new Error(`Missing base locale catalog: ${baseLocale}`);
  const keys = Object.keys(base).filter((key) => !key.startsWith("$"));
  const locales = [];
  for (const [locale, catalog] of catalogs) {
    if (locale === baseLocale) continue;
    const translated = keys.filter((key) => {
      const message = catalog[key];
      return typeof message === "string" && message.trim() !== "" && message !== base[key];
    }).length;
    locales.push({ locale, translated, total: keys.length });
  }
  const translated = locales.reduce((sum, entry) => sum + entry.translated, 0);
  const total = locales.reduce((sum, entry) => sum + entry.total, 0);
  return {
    languages: catalogs.size,
    // Floor so an incomplete catalog never rounds up to 100%.
    percent: total === 0 ? 100 : Math.floor((translated / total) * 100),
    locales,
  };
}
