import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);
const platforms = [
  "x",
  "threads",
  "bluesky",
  "devnull",
  "mastodon",
  "pixelfed",
  "peertube",
  "lemmy",
  "piefed",
  "linkedin",
  "facebook",
  "instagram",
  "youtube",
  "tiktok",
  "pinterest",
  "snapchat",
  "whatsapp",
  "slack",
  "telegram",
  "discord",
  "googlebusiness",
];
// Every mark takes the color of the text around it, so these two leave their own colors out.
const oneColor = new Set(["whatsapp", "slack"]);
const file = (platform) => `assets/logos/${platform}${oneColor.has(platform) ? "-glyph" : ""}.svg`;
const marks = Object.fromEntries(
  await Promise.all(
    platforms.map(async (platform) => [
      platform,
      (await readFile(new URL(file(platform), root), "utf8"))
        .replace(/<title>.*?<\/title>/gs, "")
        .trim(),
    ]),
  ),
);
const source = `${JSON.stringify(marks, null, 2)}\n`;
const target = new URL("apps/mobile/src/lib/platform-marks.json", root);
if (process.argv.includes("--check")) {
  if ((await readFile(target, "utf8").catch(() => "")) !== source)
    throw new Error(
      `Regenerate ${fileURLToPath(target)} with bun scripts/generate-native-platform-marks.mjs`,
    );
} else {
  await writeFile(target, source);
}
