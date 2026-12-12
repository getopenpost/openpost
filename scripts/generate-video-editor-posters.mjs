import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { devAddresses } from "./local-tools.mjs";

// Run against the frontend development server so Vite resolves the renderer's imports.
const root = fileURLToPath(new URL("..", import.meta.url));
const baseURL = process.env.OPENPOST_PREVIEW_URL ?? devAddresses(root).url;
const output = fileURLToPath(new URL("../apps/web/static/video-editor-previews/", import.meta.url));
await mkdir(output, { recursive: true });
const browser = await chromium.launch({
  args: ["--enable-unsafe-swiftshader", "--use-gl=angle", "--use-angle=swiftshader"],
});
try {
  const page = await browser.newPage();
  await page.route("**/__poster_capture", (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html><html><body></body></html>" }),
  );
  await page.goto(`${baseURL}/__poster_capture`);
  const posters = await page.evaluate(async (entry) => {
    const { renderPosters } = await import(entry);
    return renderPosters();
  }, "/scripts/render-video-editor-posters.ts");
  for (const [id, data] of Object.entries(posters)) {
    if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error(`Invalid poster ID: ${id}`);
    await writeFile(`${output}${id}.webp`, Buffer.from(data, "base64"));
  }
  console.info(`Rendered ${Object.keys(posters).length} Video Editor posters into ${output}`);
} finally {
  await browser.close();
}
