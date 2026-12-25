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
const targetPath = path.join(root, "apps/server/internal/api/handlers/mcp_video_commands.json");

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

let contents;
let count;
try {
  const {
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
  const catalog = buildMcpVideoCommandCatalog(registered);
  count = catalog.length;
  contents = serializeMcpVideoCommandCatalog(catalog);
} finally {
  await server.close();
}

if (!process.argv.includes("--check")) {
  await writeFile(targetPath, contents, "utf8");
  console.log(
    `Wrote ${count} Video Editor commands (${contents.length} bytes) to ${path.relative(root, targetPath)}.`,
  );
} else {
  let existing = "";
  try {
    existing = await readFile(targetPath, "utf8");
  } catch {
    // Missing file fails the check below.
  }
  if (existing !== contents) {
    console.error(
      "mcp_video_commands.json is stale. Run bun run --cwd apps/web generate:mcp-video-commands.",
    );
    process.exit(1);
  }
  console.log(`mcp_video_commands.json is current (${count} Video Editor commands).`);
}
