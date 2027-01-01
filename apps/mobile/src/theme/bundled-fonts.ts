/**
 * The built-in theme fonts this app carries, by the family name the server sends.
 * `assets/fonts` holds their files and `app.json` links them into both platforms.
 * Any other family without a downloadable file is drawn in the phone's own font.
 */
const BUNDLED_FAMILIES: Readonly<Record<string, string>> = {
  "Geist Variable": "Geist",
  "Inter Variable": "Inter",
  "Inter Tight Variable": "Inter Tight",
  "Manrope Variable": "Manrope",
  "Source Serif 4 Variable": "Source Serif 4",
};

export function bundledFontFamily(family: string): string | undefined {
  return BUNDLED_FAMILIES[family];
}

export function isBundledFontFamily(family: string | undefined): boolean {
  return family !== undefined && Object.values(BUNDLED_FAMILIES).includes(family);
}
