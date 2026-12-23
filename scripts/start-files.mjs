import { readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const frontend = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../apps/web");
const appPrefix = "_app/immutable/";
const list = /<script type="application\/json" id="openpost-start-files">\s*\[\]\s*<\/script>/;

const shell = "src/lib/components/workspace-shell.svelte";
const composer = [
  ".svelte-kit/generated/build/client-optimized/nodes/2.js",
  "src/lib/components/compose-shell.svelte",
];
// Pages inside the workspace shell. A page missing here still works, one request later.
const shellPages =
  /^(?:accounts|analytics|calendar|ideate|inbox|media|publications|review|search|settings|studio|today|workflows)(?:\/|\.html$)/;

/** Every file the named entries import up front, in the order a browser meets them. */
export function startFiles(manifest, entries) {
  const files = new Set();
  const seen = new Set();
  const visit = (key) => {
    if (seen.has(key)) return;
    seen.add(key);
    const chunk = manifest[key];
    if (!chunk) throw new Error(`The build manifest has no ${key}`);
    for (const file of [chunk.file, ...(chunk.css ?? [])]) files.add(file);
    for (const imported of chunk.imports ?? []) visit(imported);
  };
  entries.forEach(visit);
  return [...files];
}

/** Lists the files a signed-in start needs that the page does not already name. */
export function withStartFiles(html, files, page, languages = {}) {
  const missing = files
    .filter((file) => file.startsWith(appPrefix) && !html.includes(file))
    .map((file) => file.slice(appPrefix.length));
  const attributes = [
    page && ` data-page="${page}"`,
    Object.keys(languages).length > 0 && ` data-languages='${JSON.stringify(languages)}'`,
  ].filter(Boolean);
  if (!list.test(html)) throw new Error("The page has no place for its start files");
  return html.replace(
    list,
    () =>
      `<script type="application/json" id="openpost-start-files"${attributes.join("")}>${JSON.stringify(missing)}</script>`,
  );
}

/** The file of each language besides English, from apps/web/src/lib/build/own-language.ts. */
export function languageFiles(manifest) {
  const prefix = "virtual:openpost-language/";
  return Object.fromEntries(
    Object.entries(manifest)
      .filter(([key]) => key.startsWith(prefix))
      .map(([key, chunk]) => [key.slice(prefix.length), chunk.file.slice(appPrefix.length)]),
  );
}

async function run() {
  const build = path.join(frontend, "build");
  const manifest = JSON.parse(
    await readFile(path.join(frontend, ".svelte-kit/output/client/.vite/manifest.json"), "utf8"),
  );
  const shellFiles = startFiles(manifest, [shell]);
  const composerFiles = startFiles(manifest, [...composer, shell]);
  const languages = languageFiles(manifest);
  if (Object.keys(languages).length === 0) throw new Error("The build has no language files");
  const pages = (await readdir(build, { recursive: true }))
    .map((file) => file.split(path.sep).join("/"))
    .filter((file) => file === "index.html" || shellPages.test(file))
    .filter((file) => file.endsWith(".html"));
  await Promise.all(
    pages.map(async (file) => {
      const pathname = path.join(build, file);
      const html = await readFile(pathname, "utf8");
      const next =
        file === "index.html"
          ? withStartFiles(html, composerFiles, "composer", languages)
          : withStartFiles(html, shellFiles, undefined, languages);
      await writeFile(pathname, next);
    }),
  );
  console.log(
    `Listed start files on ${pages.length} pages, ${composerFiles.length} for the composer.`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await run();
}
