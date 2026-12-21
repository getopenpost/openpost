import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { resolveConfig } from "vite";
import { mkdtemp, writeFile, readFile, readdir, rm, chmod, mkdir, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// Keep the installed plugin and its hooks, replacing only its CLI executable.
const root = await mkdtemp(join(tmpdir(), "openpost-posthog-"));
const cli = join(root, "posthog-cli.mjs");
const defaultReceipt = join(root, "receipt.json");
const defaultHistory = join(root, "receipts.jsonl");
await writeFile(
  cli,
  `#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
const args = process.argv.slice(2);
const directory = args.includes("--directory") ? args[args.indexOf("--directory") + 1] : undefined;
const paths = directory
  ? fs.readdirSync(directory, { recursive: true }).filter(file => file.endsWith(".js.map")).map(file => path.join(directory, file.slice(0, -4)))
  : fs.readFileSync(0, "utf8").trim().split("\\n");
const maps = [];
for (const file of paths) {
  const map = JSON.parse(fs.readFileSync(file + ".map", "utf8"));
  if (!map.sourcesContent.some(source => source?.includes("fixture failure"))) process.exit(9);
  map.debug_id = randomUUID();
  fs.appendFileSync(file, "\\n/* fixture symbol " + map.debug_id + " */");
  fs.writeFileSync(file + ".map", JSON.stringify(map));
  maps.push(map);
}
const upload = JSON.stringify({paths, maps, args, host: process.env.POSTHOG_CLI_HOST, key: process.env.POSTHOG_CLI_API_KEY, project: process.env.POSTHOG_CLI_PROJECT_ID});
const receiptPath = process.env.OPENPOST_FIXTURE_RECEIPT || ${JSON.stringify(defaultReceipt)};
const historyPath = process.env.OPENPOST_FIXTURE_HISTORY || ${JSON.stringify(defaultHistory)};
fs.writeFileSync(receiptPath, upload);
fs.appendFileSync(historyPath, upload + "\\n");
if (process.env.OPENPOST_FIXTURE_UPLOAD_FAIL === "1" || (directory && process.env.OPENPOST_FIXTURE_WORKER_UPLOAD_FAIL === "1")) process.exit(7);
if (directory && process.env.OPENPOST_FIXTURE_KEEP_MAPS === "1") process.exit(0);
for (const file of paths) fs.unlinkSync(file + ".map");
`,
);
await chmod(cli, 0o755);
// createRequire resolves from the plugin wrapper's location. Supply only its
// owned CLI there; production resolves the real dependency beside the plugin.
await mkdir(join(root, "node_modules/@posthog/cli"), { recursive: true });
await symlink(cli, join(root, "node_modules/@posthog/cli/run-posthog-cli.js"));
const { postHogSourceMaps } = await import("../../scripts/posthog-source-maps");
// Production Vite runs in Node. Intercept only the CLI path in its installed
// plugin, leaving the helper and real build hooks unchanged.
const wrapper = join(root, "plugin-wrapper.mjs");
await writeFile(
  wrapper,
  `import plugin from ${JSON.stringify(import.meta.resolve("@posthog/rollup-plugin"))}; export default options => plugin({...options,cliBinaryPath:${JSON.stringify(cli)}});`,
);
const builder = join(root, "build.mjs");
await writeFile(
  builder,
  `
import {registerHooks} from 'node:module';
registerHooks({resolve(specifier,context,next){return next(specifier==='@posthog/rollup-plugin' ? ${JSON.stringify(pathToFileURL(wrapper).href)} : specifier,context);}});
const {build}=await import(${JSON.stringify(import.meta.resolve("vite"))});
const {postHogSourceMaps,uploadPostHogWorkerSourceMaps}=await import(${JSON.stringify(pathToFileURL(join(process.cwd(), "scripts/posthog-source-maps.ts")).href)});
const {workerDirectory,...options}=JSON.parse(process.argv[2]);
await build({...options,plugins:postHogSourceMaps(options.surface).plugins});
if(workerDirectory) await uploadPostHogWorkerSourceMaps(workerDirectory);
`,
);

const saved = { ...process.env };
const fixtureBaseEnv = {
  ...saved,
  POSTHOG_SOURCEMAPS_ENABLED: "1",
  POSTHOG_PERSONAL_API_KEY: "fixture-key",
  POSTHOG_PROJECT_ID: "123",
  POSTHOG_UI_HOST: "https://eu.posthog.com",
  OPENPOST_RELEASE_VERSION: "fixture-release",
  GITHUB_RUN_ID: " fixture-build ",
};

async function fixtureBuild(
  options: Record<string, unknown>,
  extraEnv: Record<string, string> = {},
) {
  const id = randomUUID();
  const stdout = join(root, `bundle-build-${id}.log`);
  const stderr = join(root, `bundle-build-${id}-error.log`);
  const child = Bun.spawn(["node", builder, JSON.stringify(options)], {
    stdout: Bun.file(stdout),
    stderr: Bun.file(stderr),
    env: { ...fixtureBaseEnv, ...extraEnv },
  });
  const status = await child.exited;
  if (status !== 0)
    throw new Error((await readFile(stdout, "utf8")) + (await readFile(stderr, "utf8")));
}

beforeAll(() => {
  Object.assign(process.env, {
    POSTHOG_SOURCEMAPS_ENABLED: "1",
    POSTHOG_PERSONAL_API_KEY: "fixture-key",
    POSTHOG_PROJECT_ID: "123",
    POSTHOG_UI_HOST: "https://eu.posthog.com",
    OPENPOST_RELEASE_VERSION: "fixture-release",
    GITHUB_RUN_ID: " fixture-build ",
  });
});
afterAll(async () => {
  process.env = saved;
  await rm(root, { recursive: true, force: true });
});

for (const surface of ["app", "marketing"] as const) {
  for (const ssr of [false, true]) {
    test(`${surface} ${ssr ? "SSR" : "client"} resolves upload scope`, async () => {
      const maps = postHogSourceMaps(surface);
      const config = await resolveConfig(
        {
          configFile: false,
          plugins: maps.plugins,
          build: { ssr },
        },
        "build",
      );
      expect(config.plugins.some((plugin) => plugin.name === "posthog-rollup-plugin")).toBe(!ssr);
    });
  }
}

test("explicit upload enablement rejects missing credentials", () => {
  for (const key of ["POSTHOG_PERSONAL_API_KEY", "POSTHOG_PROJECT_ID", "POSTHOG_UI_HOST"]) {
    const value = process.env[key];
    process.env[key] = " ";
    expect(() => postHogSourceMaps("app")).toThrow("required");
    process.env[key] = value;
  }
});

for (const ssr of [false, true]) {
  test.concurrent(`real Vite ${ssr ? "SSR" : "client"} bundle invokes only the client CLI`, async () => {
    const label = ssr ? "server" : "client";
    const receipt = join(root, `receipt-${label}.json`);
    const history = join(root, `history-${label}.jsonl`);
    const entry = join(root, `entry-${label}.js`);
    await writeFile(
      entry,
      'export function fail() { throw new Error("fixture failure"); } globalThis.fail = fail;',
    );
    const outDir = join(root, label);
    await fixtureBuild(
      {
        configFile: false,
        root,
        logLevel: "silent",
        surface: "marketing",
        build: {
          ssr,
          outDir,
          sourcemap: ssr ? "hidden" : undefined,
          minify: true,
          rollupOptions: { input: entry },
        },
      },
      { OPENPOST_FIXTURE_RECEIPT: receipt, OPENPOST_FIXTURE_HISTORY: history },
    );
    const files = await readdir(outDir, { recursive: true });
    expect(files.some((file) => file.endsWith(".map"))).toBe(false);
    const js = await readFile(
      join(
        outDir,
        files.find((file) => /\.m?js$/.test(file))!,
      ),
      "utf8",
    );
    expect(js).not.toContain("sourceMappingURL");
    if (ssr) {
      expect(await Bun.file(receipt).exists()).toBe(false);
    } else {
      const upload = JSON.parse(await readFile(receipt, "utf8"));
      expect(upload.paths).toHaveLength(1);
      expect(upload.args).toEqual([
        "sourcemap",
        "process",
        "--stdin",
        "--release-name",
        "openpost-marketing",
        "--release-version",
        "fixture-release",
        ...(fixtureBaseEnv.GITHUB_RUN_ID ? ["--build", fixtureBaseEnv.GITHUB_RUN_ID.trim()] : []),
        "--delete-after",
      ]);
      expect(upload.host).toBe("https://eu.posthog.com");
      expect(upload.maps[0].sourcesContent.join("")).toContain("fixture failure");
    }
  }, 60_000);
}

test.concurrent("client CLI failure fails the build and retains private maps", async () => {
  const receipt = join(root, "receipt-failed-client.json");
  const history = join(root, "history-failed-client.jsonl");
  const entry = join(root, "entry-failed-client.js");
  await writeFile(
    entry,
    'export function fail() { throw new Error("fixture failure"); } globalThis.fail = fail;',
  );
  const outDir = join(root, "failed-client");
  await expect(
    fixtureBuild(
      {
        configFile: false,
        root,
        logLevel: "silent",
        surface: "app",
        build: { outDir, rollupOptions: { input: entry } },
      },
      {
        OPENPOST_FIXTURE_UPLOAD_FAIL: "1",
        OPENPOST_FIXTURE_RECEIPT: receipt,
        OPENPOST_FIXTURE_HISTORY: history,
      },
    ),
  ).rejects.toThrow("Command failed with code 7");
  expect((await readdir(outDir, { recursive: true })).some((file) => file.endsWith(".map"))).toBe(
    true,
  );
  expect(await Bun.file(receipt).exists()).toBe(true);
}, 60_000);

async function workerFixtureOptions(outputName: string) {
  const workDir = join(root, `worker-src-${randomUUID()}`);
  await mkdir(workDir, { recursive: true });
  const entry = join(workDir, "worker-entry.js");
  await writeFile(
    entry,
    'globalThis.worker = new Worker(new URL("./analysis.worker.js", import.meta.url), { type: "module" }); globalThis.fail = () => { throw new Error("fixture failure"); };',
  );
  await writeFile(
    join(workDir, "analysis.worker.js"),
    'self.onmessage = () => { throw new Error("worker fixture failure"); };',
  );
  const outDir = join(root, outputName);
  return {
    configFile: false,
    root: workDir,
    logLevel: "silent",
    surface: "app",
    workerDirectory: join(outDir, "workers"),
    worker: {
      format: "es",
      rollupOptions: { output: { entryFileNames: "workers/[name]-[hash].js" } },
    },
    build: { outDir, rollupOptions: { input: entry } },
  };
}

test.concurrent("real Vite worker output uploads private maps before shipping", async () => {
  const receipt = join(root, "receipt-worker.json");
  const history = join(root, "history-worker.jsonl");
  const options = await workerFixtureOptions("worker output with spaces");
  const outDir = options.build.outDir;
  await fixtureBuild(options, {
    OPENPOST_FIXTURE_RECEIPT: receipt,
    OPENPOST_FIXTURE_HISTORY: history,
  });
  const files = await readdir(outDir, { recursive: true });
  expect(files.some((file) => file.includes("analysis.worker") && file.endsWith(".js"))).toBe(true);
  expect(files.filter((file) => file.endsWith(".map"))).toEqual([]);
  const uploads = (await readFile(history, "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  expect(uploads).toHaveLength(2);
  expect(uploads[0].args).toContain("--stdin");
  expect(uploads[1].args).toEqual([
    "sourcemap",
    "process",
    "--directory",
    join(outDir, "workers"),
    "--release-name",
    "openpost-app",
    "--release-version",
    "fixture-release",
    ...(fixtureBaseEnv.GITHUB_RUN_ID ? ["--build", fixtureBaseEnv.GITHUB_RUN_ID.trim()] : []),
    "--delete-after",
  ]);
  for (const upload of uploads) {
    expect(upload.host).toBe("https://eu.posthog.com");
    expect(upload.key).toBe("fixture-key");
    expect(upload.project).toBe("123");
    for (const [index, file] of upload.paths.entries()) {
      const js = await readFile(file, "utf8");
      expect(js).toContain(upload.maps[index].debug_id);
      expect(js).not.toContain("sourceMappingURL");
      expect(upload.maps[index].sourcesContent.join("")).toContain("fixture failure");
    }
  }
}, 60_000);

for (const [flag, message] of [
  ["OPENPOST_FIXTURE_WORKER_UPLOAD_FAIL", "PostHog worker source-map upload failed (7)"],
  ["OPENPOST_FIXTURE_KEEP_MAPS", "PostHog worker source maps remain after upload"],
]) {
  test.concurrent(`worker processing rejects ${flag} and retains maps`, async () => {
    const receipt = join(root, `receipt-${flag}.json`);
    const history = join(root, `history-${flag}.jsonl`);
    const outDir = join(root, flag);
    await expect(
      fixtureBuild(await workerFixtureOptions(flag), {
        [flag]: "1",
        OPENPOST_FIXTURE_RECEIPT: receipt,
        OPENPOST_FIXTURE_HISTORY: history,
      }),
    ).rejects.toThrow(message);
    const files = await readdir(outDir, { recursive: true });
    expect(files.some((file) => file.startsWith("workers/") && file.endsWith(".map"))).toBe(true);
    expect(files.some((file) => file.startsWith("assets/") && file.endsWith(".map"))).toBe(false);
  }, 60_000);
}

// The configs load in Node, as the builds do: @vite-pwa/sveltekit imports
// `findPackageJSON` from node:module, which Bun does not provide.
const readSourcemapSettings = `import { loadConfigFromFile } from "vite";
const settings = [];
for (const isSsrBuild of [false, true]) {
  const loaded = await loadConfigFromFile({ command: "build", mode: "production", isSsrBuild }, "vite.config.ts");
  settings.push(loaded?.config.build?.sourcemap);
}
console.log(JSON.stringify(settings));`;

for (const surface of ["web", "marketing"]) {
  test.concurrent(`${surface} actual Vite config keeps hidden maps only for client`, async () => {
    const child = Bun.spawn(["node", "--input-type=module", "-e", readSourcemapSettings], {
      cwd: join(process.cwd(), "apps", surface),
      env: fixtureBaseEnv,
      stdout: "pipe",
      stderr: "pipe",
    });
    const [exitCode, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    expect(exitCode, stderr).toBe(0);
    const lines = stdout.trim().split("\n");
    expect(JSON.parse(lines.at(-1) ?? "null")).toEqual(["hidden", false]);
    // Loading a real SvelteKit Vite config in Node takes several seconds on a
    // busy CI runner, past bun's 5 s default.
  }, 60_000);
}

test.concurrent("adapter-static shipping output excludes server code and prerender failures stay in logs", async () => {
  const createStaticFixture = async (name: string, failPrerender: boolean) => {
    const fixture = join(root, name);
    await mkdir(join(fixture, "src/routes"), { recursive: true });
    await symlink(join(process.cwd(), "node_modules"), join(fixture, "node_modules"));
    await Promise.all([
      writeFile(join(fixture, "package.json"), '{"type":"module"}'),
      writeFile(
        join(fixture, "vite.config.js"),
        `import adapter from '@sveltejs/adapter-static'; import { sveltekit } from '@sveltejs/kit/vite'; export default { plugins: [sveltekit({ adapter: adapter({ pages: 'dist', assets: 'dist', strict: true }) })] };`,
      ),
      writeFile(
        join(fixture, "src/app.html"),
        "<html><head>%sveltekit.head%</head><body><div>%sveltekit.body%</div></body></html>",
      ),
      writeFile(join(fixture, "src/routes/+layout.js"), "export const prerender = true;"),
      writeFile(join(fixture, "src/routes/+page.svelte"), "<h1>Static fixture</h1>"),
      ...(failPrerender
        ? [
            writeFile(
              join(fixture, "src/routes/+page.server.js"),
              'export function load() { throw new Error("prerender fixture failure"); }',
            ),
          ]
        : []),
    ]);
    const logFile = join(root, `${name}-build.log`);
    const errorFile = join(root, `${name}-build-error.log`);
    const child = Bun.spawn(
      [process.execPath, join(process.cwd(), "node_modules/vite/bin/vite.js"), "build"],
      {
        cwd: fixture,
        stdout: Bun.file(logFile),
        stderr: Bun.file(errorFile),
        env: { ...fixtureBaseEnv, POSTHOG_SOURCEMAPS_ENABLED: "0" },
      },
    );
    const code = await child.exited;
    return {
      fixture,
      code,
      log: (await readFile(logFile, "utf8")) + (await readFile(errorFile, "utf8")),
    };
  };

  const [success, failure] = await Promise.all([
    createStaticFixture("static-site-success", false),
    createStaticFixture("static-site-failure", true),
  ]);
  expect(success.code, success.log).toBe(0);
  const files = await readdir(join(success.fixture, "dist"), { recursive: true });
  expect(files).toContain("index.html");
  expect(files.some((file) => /(^|\/)server(\/|$)|\.map$/.test(file))).toBe(false);
  expect(await Bun.file(join(success.fixture, ".svelte-kit/output/server/index.js")).exists()).toBe(
    true,
  );
  expect(failure.code).not.toBe(0);
  expect(failure.log).toContain("prerender fixture failure");
}, 60_000);

// Vite 8 builds every SvelteKit environment in one app builder, where
// isSsrBuild stays false for the server bundle. Scope must follow the
// environment: only the client keeps hidden maps and reaches the uploader.
for (const surface of ["app", "marketing"] as const) {
  test(`${surface} environments keep maps and uploads on the client`, async () => {
    const maps = postHogSourceMaps(surface);
    const config = await resolveConfig(
      {
        configFile: false,
        plugins: maps.plugins,
        build: { sourcemap: "hidden" },
        environments: { client: {}, ssr: {} },
      },
      "build",
    );
    expect(config.environments.client?.build.sourcemap).toBe("hidden");
    expect(config.environments.ssr?.build.sourcemap).toBe(false);
    const uploader = config.plugins.find((plugin) => plugin.name === "posthog-rollup-plugin");
    expect(uploader?.applyToEnvironment?.({ name: "client" } as never)).toBe(true);
    expect(uploader?.applyToEnvironment?.({ name: "ssr" } as never)).toBe(false);
  });
}

test("release identity is mandatory and disabled uploads need no credentials", () => {
  const keys = [
    "OPENPOST_RELEASE_VERSION",
    "GITHUB_SHA",
    "CF_PAGES_COMMIT_SHA",
    "VITE_OPENPOST_REVISION",
  ];
  const values = keys.map((key) => process.env[key]);
  try {
    for (const key of keys) delete process.env[key];
    expect(() => postHogSourceMaps("marketing")).toThrow("required");
    process.env.POSTHOG_SOURCEMAPS_ENABLED = "0";
    expect(postHogSourceMaps("marketing")).toEqual({ enabled: false, plugins: [] });
  } finally {
    keys.forEach((key, index) => {
      if (values[index] === undefined) delete process.env[key];
      else process.env[key] = values[index];
    });
    process.env.POSTHOG_SOURCEMAPS_ENABLED = "1";
  }
});
