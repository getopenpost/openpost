// Generates apps/server/internal/api/handlers/mcp_video_commands.json from the
// real Video Editor command registry so MCP search_operations uses the exact
// commands, descriptions, keywords and JSON Schemas that ship in the web app.
import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const webRoot = path.join(root, "apps/web");
const editorPagePath = path.join(webRoot, "src/routes/video-editor/[id]/+page.svelte");
const videoTargetPath = path.join(
  root,
  "apps/server/internal/api/handlers/mcp_video_commands.json",
);
const imageTargetPath = path.join(
  root,
  "apps/server/internal/api/handlers/mcp_image_commands.json",
);

const webRequire = createRequire(path.join(webRoot, "package.json"));
const { createServer } = await import(webRequire.resolve("vite"));
const { svelte } = await import(webRequire.resolve("@sveltejs/vite-plugin-svelte"));

const [enMessages, pageSource] = await Promise.all([
  readFile(path.join(webRoot, "messages/en.json"), "utf8").then((raw) => JSON.parse(raw)),
  readFile(editorPagePath, "utf8"),
]);

const server = await createServer({
  root: webRoot,
  configFile: false,
  logLevel: "error",
  server: { middlewareMode: true, watch: null },
  optimizeDeps: { noDiscovery: true },
  resolve: {
    alias: [
      { find: /^#lib\/(.*)$/, replacement: path.join(webRoot, "src/lib/$1") },
      { find: /^\$lib\/(.*)$/, replacement: path.join(webRoot, "src/lib/$1") },
    ],
  },
  plugins: [
    svelte({
      dynamicCompileOptions: ({ filename }) =>
        filename.includes("node_modules") ? undefined : { runes: true },
    }),
    {
      name: "openpost-mcp-video-commands-stubs",
      enforce: "pre",
      resolveId(id) {
        if (id === "#lib/paraglide/messages.js" || id.endsWith("/paraglide/messages.js")) {
          return "\0openpost-en-messages";
        }
        if (id === "#lib/paraglide/runtime.js" || id.endsWith("/paraglide/runtime.js")) {
          return "\0openpost-en-runtime";
        }
        if (id.startsWith("$app/") || id.startsWith("$env/")) {
          return `\0openpost-stub:${id}`;
        }
        return null;
      },
      load(id) {
        if (id === "\0openpost-en-messages") {
          return `const en = ${JSON.stringify(enMessages)};
export const m = new Proxy({}, { get: (_, key) => () => en[String(key)] ?? String(key) });`;
        }
        if (id === "\0openpost-en-runtime") {
          return `export const getLocale = () => "en";
export const getTextDirection = () => "ltr";
export const locales = ["en"];
export const baseLocale = "en";`;
        }
        if (id === "\0openpost-stub:$app/environment" || id === "\0openpost-stub:$app/env") {
          return `export const browser = false;
export const dev = false;
export const building = false;
export const version = "0";`;
        }
        if (id.startsWith("\0openpost-stub:$app/") || id.startsWith("\0openpost-stub:$env/")) {
          return `export const base = "";
export const assets = "";
export const env = {};
export const page = {};
export const goto = () => {};
export default {};`;
        }
        return null;
      },
    },
  ],
});

let videoContents;
let videoCount;
let imageContents;
let imageCount;
try {
  const {
    buildMcpImageCommandCatalog,
    buildMcpVideoCommandCatalog,
    loadRegisteredEditorCommands,
    serializeMcpVideoCommandCatalog,
  } = await server.ssrLoadModule("/src/lib/editor-agent/registered-commands.ts");

  const loadModule = (specifier) => {
    if (specifier.startsWith("#lib/")) {
      return server.ssrLoadModule(`/src/lib/${specifier.slice("#lib/".length)}`);
    }
    if (specifier.startsWith("$lib/")) {
      return server.ssrLoadModule(`/src/lib/${specifier.slice("$lib/".length)}`);
    }
    if (specifier.startsWith(".")) {
      const resolved = path.resolve(path.dirname(editorPagePath), specifier);
      return server.ssrLoadModule(resolved);
    }
    return server.ssrLoadModule(specifier);
  };

  const registered = await loadRegisteredEditorCommands(pageSource, loadModule);
  const videoCatalog = buildMcpVideoCommandCatalog(registered);
  videoCount = videoCatalog.length;
  videoContents = serializeMcpVideoCommandCatalog(videoCatalog);

  const { imageActions } = await server.ssrLoadModule("/src/lib/image-editor/actions/registry.ts");
  const imageCatalog = buildMcpImageCommandCatalog(imageActions);
  imageCount = imageCatalog.length;
  imageContents = serializeMcpVideoCommandCatalog(imageCatalog);
} finally {
  await server.close();
}

const targets = [
  { label: "Video Editor", file: videoTargetPath, count: videoCount, contents: videoContents },
  { label: "Image Editor", file: imageTargetPath, count: imageCount, contents: imageContents },
];

if (!process.argv.includes("--check")) {
  for (const target of targets) {
    await writeFile(target.file, target.contents, "utf8");
    console.log(
      `Wrote ${target.count} ${target.label} commands (${target.contents.length} bytes) to ${path.relative(root, target.file)}.`,
    );
  }
} else {
  let stale = false;
  for (const target of targets) {
    let existing = "";
    try {
      existing = await readFile(target.file, "utf8");
    } catch {
      // Missing file fails the check below.
    }
    if (existing !== target.contents) {
      console.error(
        `${path.basename(target.file)} is stale. Run bun run --cwd apps/web generate:mcp-video-commands.`,
      );
      stale = true;
    } else {
      console.log(
        `${path.basename(target.file)} is current (${target.count} ${target.label} commands).`,
      );
    }
  }
  if (stale) process.exit(1);
}
