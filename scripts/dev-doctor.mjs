import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statfsSync } from "node:fs";
import { packageManager } from "../package.json";
import { serverToolProblem } from "./local-tools.mjs";

const scope = process.argv[2];
const setup = `bun run setup${scope ? " " + scope : ""}`;
let warnings = 0;
const pass = (message) => console.log(`OK    ${message}`);
function warn(message) {
  warnings++;
  console.log(`WARN  ${message}`);
}

function output(tool, ...args) {
  // A diagnostic must not download another Go toolchain.
  const result = spawnSync(tool, args, {
    encoding: "utf8",
    env: { ...process.env, GOTOOLCHAIN: "local" },
  });
  return result.status === 0 ? result.stdout.trim() : undefined;
}

function checkWorktree() {
  const git = (...args) => output("git", ...args);
  const version = git("--version");
  if (!version) return warn("Git is unavailable.");
  pass(`${version} at ${Bun.which("git")}.`);
  const status = git("--no-optional-locks", "status", "--short");
  if (status === undefined) return warn("Cannot inspect the Git worktree.");
  if (status) warn(`The worktree has ${status.split("\n").length} changed or untracked path(s).`);
  else pass("The worktree is clean.");

  const branch = git("branch", "--show-current") || "detached HEAD";
  const upstream = git("rev-parse", "--abbrev-ref", "@{upstream}");
  if (!upstream) warn(`${branch} has no configured upstream.`);
  else {
    const counts = git("rev-list", "--left-right", "--count", `HEAD...${upstream}`);
    if (!counts) warn(`Cannot compare ${branch} with ${upstream}.`);
    else {
      const [ahead, behind] = counts.split(/\s+/).map(Number);
      if (ahead || behind)
        warn(`${branch} is ${ahead} commit(s) ahead and ${behind} behind ${upstream}.`);
      else pass(`${branch} matches ${upstream}.`);
    }
  }
  const listing = git("worktree", "list", "--porcelain");
  if (!listing) return warn("Cannot list linked worktrees.");
  const paths = [...listing.matchAll(/^worktree (.+)$/gm)].map((match) => match[1]);
  if (paths.length > 1)
    warn(`${paths.length} linked worktrees are registered.\n      ${paths.join("\n      ")}`);
  else pass("No extra linked worktrees are registered.");
  if (/^prunable\b/m.test(listing)) warn("Prunable worktree metadata exists.");
}

async function checkBrowser() {
  if (!existsSync("node_modules/.bin/playwright"))
    return warn(`Playwright is missing. Run ${setup}.`);
  let executable = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  if (!executable) {
    const { chromium } = await import("@playwright/test").catch(() => ({}));
    if (!chromium) return warn(`Cannot load Playwright. Run ${setup}.`);
    executable = chromium.executablePath();
  }
  if (Bun.which(executable)) pass(`Playwright Chromium is available at ${executable}.`);
  else if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH)
    warn(`Check PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH. Cannot execute ${executable}.`);
  else warn("Playwright Chromium is missing. Run bun run browser:install.");
}

function checkServer() {
  const problem = serverToolProblem();
  if (problem) return warn(`${problem} For web-only setup, run bun run setup --help.`);
  const go = output("go", "version");
  const required = existsSync("apps/server/go.mod")
    ? readFileSync("apps/server/go.mod", "utf8").match(/^go (\S+)/m)?.[1]
    : undefined;
  if (!go) warn("Cannot determine the Go version.");
  else if (!required) warn("Cannot determine the required Go version from apps/server/go.mod.");
  else {
    const installed = go.match(/\bgo(\d+\.\d+\.\d+)/)?.[1];
    const local = process.env.GOTOOLCHAIN === "local";
    const report = local && installed && Bun.semver.order(installed, required) < 0 ? warn : pass;
    report(
      `${go} at ${Bun.which("go")}. Server requires Go ${required} (GOTOOLCHAIN=${process.env.GOTOOLCHAIN}).`,
    );
  }
  pass(`PostgreSQL 17 at ${Bun.which("postgres")}.`);
  const url = process.env.OPENPOST_TEST_POSTGRES_URL;
  if (url && output("pg_isready", "-q", "-t", "2", "-d", url) !== undefined)
    pass("The configured PostgreSQL test server accepts connections.");
  else if (process.env.CI)
    warn("CI needs OPENPOST_TEST_POSTGRES_URL pointing to a reachable test server.");
  else pass("Backend and app browser tests start an isolated PostgreSQL server on demand.");
}

console.log(`OpenPost development doctor${scope ? " (" + scope + ")" : ""}\n`);
const { bavail, bsize } = statfsSync(".");
const gib = Math.floor((bavail * bsize) / 1024 ** 3);
if (gib < 10)
  warn(`Only ${gib} GiB is free. Start long verification and release work with at least 10 GiB.`);
else pass(`${gib} GiB of disk space is free.`);

if (packageManager === `bun@${Bun.version}`) pass(`${packageManager} at ${process.execPath}.`);
else
  warn(`Running bun@${Bun.version} at ${process.execPath}. This checkout pins ${packageManager}.`);
const node = output("node", "--version");
if (node) pass(`Node.js ${node} at ${Bun.which("node")}.`);
else warn("Missing Node.js. Install Node.js 24 or use Devenv.");
checkWorktree();

const workspace = [
  "node_modules/.bin/turbo",
  "packages/dither/dist/index.js",
  "packages/ui/dist/index.js",
];
if (!workspace.every(existsSync))
  warn(`Workspace dependencies are missing or incomplete. Run ${setup}.`);
else if (!scope) await checkBrowser();
if (!scope) checkServer();
console.log(
  warnings ? `\nDoctor finished with ${warnings} warning(s).` : "\nDoctor finished cleanly.",
);
