// Opens the Video Editor from this checkout with one folder of footage in it,
// or the Image Editor with a design, ready for an agent: the current code, a
// local account, folder access and a project. See docs/development/setup.md.
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { chromium } from "@playwright/test";
import { devAddresses } from "./local-tools.mjs";

const root = path.resolve(import.meta.dirname, "..");
const { url: origin } = devAddresses(root);
const stateDirectory = path.join(root, ".devenv/state/editor");
const profile = path.join(stateDirectory, "profile");
const accountFile = path.join(stateDirectory, "account.json");
const usage = `Usage:
  bun run editor <folder> [--headless]     open a project on that folder
  bun run editor image [title] [--headless]
                                           open an image design, as a tab of the editor
                                           that runs already or in a browser of its own
  bun run editor upload <files...>         put pictures in the media library of that account
  bun run editor call <tool> [json | -]    call an OpenPost MCP tool in it`;

const readJSON = (file) => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined);

function saveAccount(account) {
  mkdirSync(stateDirectory, { recursive: true });
  writeFileSync(accountFile, JSON.stringify(account, null, 2), { mode: 0o600 });
}

async function post(route, data, token) {
  const response = await fetch(origin + route, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(data),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${route} answered ${response.status}: ${text.slice(0, 400)}`);
  return JSON.parse(text);
}

async function isReady() {
  try {
    const response = await fetch(`${origin}/api/v1/ready`, { signal: AbortSignal.timeout(2000) });
    return response.ok && (await response.json()).status === "ready";
  } catch {
    return false;
  }
}

async function startServer() {
  if (await isReady()) return;
  const server = spawn("bun", ["dev"], { cwd: root, stdio: "inherit" });
  process.on("exit", () => server.kill("SIGTERM"));
  const deadline = Date.now() + 300_000;
  while (!(await isReady())) {
    if (server.exitCode !== null) throw new Error("bun dev stopped before OpenPost was ready.");
    if (Date.now() > deadline) throw new Error("OpenPost did not become ready in five minutes.");
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

async function localAccount() {
  const saved = readJSON(accountFile);
  if (saved) return saved;
  const name = `editor-${randomBytes(4).toString("hex")}`;
  const password = `${randomUUID()}Aa4!`;
  const { token: session } = await post("/api/v1/auth/register", {
    email: `${name}@example.com`,
    username: name,
    password,
  });
  const workspace = await post("/api/v1/workspaces", { name: "Local editor" }, session);
  const { token } = await post(
    "/api/v1/api-tokens",
    {
      name: "Local editor",
      scope: "mcp:full",
      workspace_id: workspace.id,
      current_password: password,
    },
    session,
  );
  const account = { workspace: workspace.id, session, token, projects: {} };
  saveAccount(account);
  return account;
}

// Chromium asks before a page may write to a folder, in a window nobody can
// click when it runs headless. This profile belongs to this script, so it
// records the answer for this one folder and this one address up front.
function allowFolder(folder) {
  const file = path.join(profile, "Default/Preferences");
  const preferences = readJSON(file) ?? {};
  const exceptions = (((preferences.profile ??= {}).content_settings ??= {}).exceptions ??= {});
  const site = `${origin},*`;
  const modified = String((Date.now() + 11_644_473_600_000) * 1000);
  exceptions.file_system_access_chooser_data = {
    [site]: {
      last_modified: modified,
      setting: {
        "chosen-objects": [
          {
            "display-name": path.basename(folder),
            "is-directory": true,
            path: folder,
            readable: true,
            writable: true,
          },
        ],
      },
    },
  };
  exceptions.file_system_access_extended_permission = {
    [site]: { last_modified: modified, setting: 1 },
  };
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(preferences));
}

// The folder reaches the page as a drop, and "Choose folder" then returns it.
async function giveFolder(page, folder) {
  await page.goto(`${origin}/api/v1/ready`);
  await page.evaluate(() => {
    window.droppedFolder = new Promise((resolve) => {
      document.ondragover = (event) => event.preventDefault();
      document.ondrop = async (event) => {
        event.preventDefault();
        const handle = await event.dataTransfer.items[0].getAsFileSystemHandle();
        const open = indexedDB.open("openpost-local-editor", 1);
        open.onupgradeneeded = () => open.result.createObjectStore("folder");
        open.onsuccess = () => {
          const write = open.result.transaction("folder", "readwrite");
          write.objectStore("folder").put(handle, "current");
          write.oncomplete = () => {
            open.result.close();
            resolve(handle.queryPermission({ mode: "readwrite" }));
          };
        };
      };
    });
  });
  const session = await page.context().newCDPSession(page);
  const data = { items: [], files: [folder], dragOperationsMask: 1 };
  for (const type of ["dragEnter", "dragOver", "drop"])
    await session.send("Input.dispatchDragEvent", { type, x: 10, y: 10, data });
  // Chromium never answers for folders it protects, such as the ones in ~/.cache.
  const permission = await page.evaluate(() =>
    Promise.race([window.droppedFolder, new Promise((resolve) => setTimeout(resolve, 10_000))]),
  );
  if (permission !== "granted")
    throw new Error(`Chromium did not open ${folder}. Hidden and system folders are not allowed.`);
}

function useGivenFolder() {
  Object.defineProperty(window, "showDirectoryPicker", {
    configurable: true,
    value: () =>
      new Promise((resolve, reject) => {
        const open = indexedDB.open("openpost-local-editor", 1);
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const read = open.result.transaction("folder").objectStore("folder").get("current");
          read.onsuccess = () => resolve(read.result);
          read.onerror = () => reject(read.error);
        };
      }),
  });
}

// The editor remembers the last folder, so another one takes "Choose a different folder".
async function chooseFolder(area) {
  await area.getByRole("button", { name: /^Choose (a different )?folder$/ }).click();
}

async function openProject(page, account, folder) {
  const ready = page.locator("[data-document-menu]");
  const saved = account.projects[folder];
  if (saved) {
    await page.goto(`${origin}/video-editor/${saved}`);
    const other = page.getByRole("button", { name: "Choose a different folder" });
    await ready.or(other).first().waitFor({ timeout: 120_000 });
    if (await other.isVisible()) await chooseFolder(page);
  } else {
    await page.goto(`${origin}/video-editor`);
    await page.getByRole("button", { name: "New video", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "New video" });
    await dialog.getByRole("radio", { name: "This device" }).check();
    await dialog.locator("input[type=text], input:not([type])").first().fill(path.basename(folder));
    await chooseFolder(dialog);
    await dialog.getByRole("button", { name: "Create", exact: true }).click();
  }
  await ready.waitFor({ timeout: 120_000 });
  account.projects[folder] = new URL(page.url()).pathname.split("/").at(-1);
  saveAccount(account);
}

async function launch(account, headless) {
  const context = await chromium.launchPersistentContext(profile, {
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
    headless: false,
    viewport: headless ? { width: 1600, height: 1000 } : null,
    args: [
      ...(headless ? ["--headless=new"] : []),
      // Transcription, effects and previews are far slower without the GPU,
      // and Linux builds of Chromium leave WebGPU off.
      ...(process.platform === "linux"
        ? ["--enable-unsafe-webgpu", "--enable-features=Vulkan", "--use-angle=vulkan"]
        : []),
      "--ignore-gpu-blocklist",
      // An agent works while the window is behind others.
      "--disable-background-timer-throttling",
      "--disable-backgrounding-occluded-windows",
      "--disable-renderer-backgrounding",
      // `bun run editor image` adds its tab through this port, on this machine only.
      `--remote-debugging-port=${process.env.OPENPOST_EDITOR_DEBUG_PORT || 0}`,
    ],
  });
  await context.addCookies([
    {
      name: "openpost_session",
      value: account.session,
      url: origin,
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  return context;
}

function reportProblems(page) {
  page.on("pageerror", (error) => console.error(`Page error: ${error.message}`));
  // The page shows people a plain sentence and keeps the cause for its console.
  page.on("console", (message) => {
    if (message.type() === "error") console.error(`Page console: ${message.text().slice(0, 1000)}`);
  });
  page.on("crash", () => console.error("The editor tab crashed."));
}

/** Keeps the browser open until someone closes it or stops this script. */
async function untilClosed(context) {
  await new Promise((resolve) => {
    context.on("close", resolve);
    for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, resolve);
  });
  await context.close().catch(() => {});
}

async function open(folderArgument, headless) {
  const folder = realpathSync(folderArgument);
  if (!statSync(folder).isDirectory()) throw new Error(`${folder} is not a folder.`);
  await startServer();
  const account = await localAccount();
  allowFolder(folder);
  const context = await launch(account, headless);
  const page = context.pages()[0] ?? (await context.newPage());
  reportProblems(page);
  await context.addInitScript(useGivenFolder);
  await giveFolder(page, folder);
  await openProject(page, account, folder);
  const graphics = await page.evaluate(async () => {
    const adapter = await navigator.gpu?.requestAdapter();
    return adapter && !adapter.info.isFallbackAdapter ? adapter.info.vendor : "none";
  });
  console.log(`
Editing ${folder}
Project: ${page.url()}
Graphics card: ${graphics === "none" ? "not available, transcription will be slow" : graphics}
MCP server: ${origin}/mcp, with the token in ${path.relative(root, accountFile)}
Editor ready. Ctrl-C closes it.`);
  await untilClosed(context);
}

/** The browser of an editor that runs already, or undefined. */
async function runningBrowser() {
  const file = path.join(profile, "DevToolsActivePort");
  if (!existsSync(file)) return undefined;
  const [port] = readFileSync(file, "utf8").split("\n");
  // The file outlives a browser that was killed.
  return chromium
    .connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 5000 })
    .catch(() => undefined);
}

async function openImage(title, headless) {
  await startServer();
  const account = await localAccount();
  const designs = (account.designs ??= {});
  if (!designs[title]) {
    const design = await post(
      "/api/v1/image-editor/designs",
      {
        workspace_id: account.workspace,
        title,
        preset_key: "youtube-thumbnail",
        width_px: 0,
        height_px: 0,
      },
      account.session,
    );
    designs[title] = design.id;
    saveAccount(account);
  }
  const running = await runningBrowser();
  const context = running?.contexts()[0] ?? (await launch(account, headless));
  const page = running
    ? await context.newPage()
    : (context.pages()[0] ?? (await context.newPage()));
  reportProblems(page);
  const stage = page.locator('[data-testid="image-editor-stage"]').first();
  // Vite prepares its modules on the first visit, and a page that asked too early stays empty.
  for (let attempt = 1; ; attempt++) {
    await page.goto(`${origin}/image-editor/${designs[title]}`, { waitUntil: "commit" });
    const opened = await stage.waitFor({ timeout: 45_000 }).then(
      () => true,
      () => false,
    );
    if (opened) break;
    if (attempt === 3) throw new Error("The design did not open. The messages above may say why.");
  }
  console.log(`
Design: ${page.url()}
MCP server: ${origin}/mcp, with the token in ${path.relative(root, accountFile)}
Editor ready.${running ? " It is a tab of the editor that runs already." : " Ctrl-C closes it."}`);
  if (running) await running.close();
  else await untilClosed(context);
}

async function upload(files) {
  if (!files.length) throw new Error(usage);
  for (const file of files)
    await call(
      "upload_media_base64",
      JSON.stringify({
        filename: path.basename(file),
        content_base64: readFileSync(file).toString("base64"),
      }),
      (result) => `${result.media.id}  ${path.basename(file)}`,
    );
}

async function call(name, input = "{}", show = JSON.stringify) {
  const account = readJSON(accountFile);
  if (!name || !account) throw new Error(`Open an editor first.\n${usage}`);
  const args = JSON.parse(input === "-" ? readFileSync(0, "utf8") : input);
  const reply = await post(
    "/mcp",
    {
      jsonrpc: "2.0",
      id: randomUUID(),
      method: "tools/call",
      params: { name, arguments: { workspace_id: account.workspace, ...args } },
    },
    account.token,
  );
  const failed = Boolean(reply.error || reply.result.isError);
  const result = reply.error ?? reply.result.structuredContent ?? reply.result;
  console.log(failed ? JSON.stringify(result) : show(result));
  if (failed) process.exitCode = 1;
}

const [first, ...rest] = process.argv.slice(2);
try {
  if (!first || first === "--help") console.log(usage);
  else if (first === "call") await call(...rest);
  else if (first === "upload") await upload(rest);
  else if (first === "image") {
    await openImage(
      rest.find((entry) => !entry.startsWith("--")) ?? "Thumbnail",
      rest.includes("--headless"),
    );
    process.exit(0);
  } else {
    await open(first, rest.includes("--headless"));
    process.exit(0);
  }
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
