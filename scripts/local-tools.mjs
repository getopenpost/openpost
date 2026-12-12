import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

// A linked worktree may not have entered its own Devenv shell yet. Reuse
// only the pinned tool binaries, never another checkout's state or settings.
export function localToolPath(root, env = process.env) {
  const current = env.PATH ?? "";
  if (env.CI || env.DEVENV_ROOT === root) return current;
  let bin = path.join(root, ".devenv/profile/bin");
  if (!existsSync(bin)) {
    const git = spawnSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
      cwd: root,
      encoding: "utf8",
    });
    if (git.status !== 0) return current;
    const main = path.dirname(git.stdout.trim());
    bin = path.join(main, ".devenv/profile/bin");
    if (main === root || !existsSync(bin) || !realpathSync(bin).startsWith("/nix/store/"))
      return current;
    const matches = (file) => {
      const a = path.join(main, file),
        b = path.join(root, file);
      return existsSync(a) && existsSync(b) && readFileSync(a).equals(readFileSync(b));
    };
    if (
      !["devenv.lock", "devenv.yaml", "apps/web/devenv.nix", "apps/server/devenv.nix"].every(
        matches,
      )
    )
      return current;
    if (!matches("devenv.nix")) {
      // Service changes can select different binaries. Only promote the exact
      // Bun version pinned by this checkout, since it also runs script tests.
      const bun = path.join(bin, "bun");
      const { packageManager } = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
      const version = spawnSync(bun, ["--version"], { encoding: "utf8" });
      const paths = current.split(path.delimiter);
      if (version.status === 0 && packageManager === `bun@${version.stdout.trim()}`) {
        paths.unshift(path.dirname(realpathSync(bun)));
      }
      return [...new Set([...paths, bin])].join(path.delimiter);
    }
  }
  if (current.split(path.delimiter).includes(bin)) return current;
  return [bin, current].join(path.delimiter);
}

export function nodeTool(scope) {
  const executable = Bun.which("node", { PATH: process.env.PATH });
  const advice = "Install Node.js 24 or use Devenv.";
  if (!executable) return { problem: `Missing Node.js. ${advice}` };
  const result = spawnSync(executable, ["--version"], { encoding: "utf8" });
  const version = result.stdout?.trim();
  if (result.status !== 0 || !version)
    return { problem: `Cannot determine the Node.js version at ${executable}. ${advice}` };

  // Check before install. All scopes build UI with vite-plugin-svelte.
  // Docs loads @posthog/nextjs-config, while the other sites use SvelteKit.
  const range = scope === "docs" ? "^20.20.0 || ^22.22.0 || >=24.0.0" : "^22.17.0 || >=24.0.0";
  if (!Bun.semver.satisfies(version, range))
    return { problem: `Node.js ${version} at ${executable} does not satisfy ${range}. ${advice}` };
  return { version, executable };
}

export function serverToolProblem() {
  const missing = ["go", "postgres", "psql", "initdb", "pg_ctl", "pg_isready", "createdb"].filter(
    (name) => !Bun.which(name, { PATH: process.env.PATH }),
  );
  if (missing.length)
    return `Missing ${missing.join(", ")}. Install Go and PostgreSQL 17 or use Devenv.`;
  const result = spawnSync(Bun.which("postgres", { PATH: process.env.PATH }), ["--version"], {
    encoding: "utf8",
    env: process.env,
  });
  if (result.status !== 0 || !/\b17\./.test(result.stdout))
    return "OpenPost needs PostgreSQL 17. Check the postgres binary on PATH or use Devenv.";
}

export function devAddresses(root) {
  const id = createHash("sha256").update(path.resolve(root)).digest("hex").slice(0, 12);
  const port = 20000 + (parseInt(id.slice(0, 6), 16) % 10000) * 2;
  return {
    port,
    url: `http://openpost-${id}.localhost:${port}`,
    apiPort: port + 1,
    api: `http://127.0.0.1:${port + 1}`,
  };
}

export function privateServerSettings(root) {
  const data = path.join(root, ".devenv/state/app");
  const settings = {
    OPENPOST_EDITION: "selfhost",
    OPENPOST_STORAGE_DRIVER: "local",
    OPENPOST_MEDIA_PATH: path.join(data, "media"),
    OPENPOST_DATABASE_PATH: path.join(data, "openpost.db"),
    OPENPOST_DIAGNOSTICS_ENABLED: "false",
    OPENPOST_TELEMETRY_ENABLED: "false",
  };
  // Empty values also prevent apps/server/.env from supplying another instance's keys.
  for (const key of [
    "DATABASE_URL",
    "OPENPOST_DATABASE_URL",
    "OPENPOST_DB_PATH",
    "JWT_SECRET",
    "OPENPOST_JWT_SECRET",
    "ENCRYPTION_KEY",
    "OPENPOST_ENCRYPTION_KEY",
    "OPENPOST_ENCRYPTION_KEY_ID",
    "OPENPOST_ENCRYPTION_PREVIOUS_KEYS",
    "OPENPOST_MEDIA_SIGNING_KEY",
    "OPENPOST_PROXY_AUTH_SECRET",
  ]) {
    settings[key] = "";
    settings[`${key}_FILE`] = "";
  }
  return settings;
}

// The API may still be compiling when Vite starts accepting connections.
export async function announceDevServer(root, signal) {
  const { port, url, api } = devAddresses(root);
  const ready = async (origin) => {
    try {
      const response = await fetch(origin + "/api/v1/ready", { signal: AbortSignal.timeout(2000) });
      return response.ok && (await response.json()).status === "ready";
    } catch {
      return false;
    }
  };
  const deadline = Date.now() + 300_000;
  while (!signal.aborted && Date.now() < deadline) {
    if ((await ready(api)) && (await ready(`http://127.0.0.1:${port}`))) {
      if (!signal.aborted) console.log(`\nOpenPost ready at ${url}\n`);
      return;
    }
    await Bun.sleep(500);
  }
  if (!signal.aborted)
    throw new Error(`OpenPost did not become ready at ${url} within five minutes.`);
}
