import { rmSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const docsRoot = path.resolve(scriptDir, "..");
const repoRoot = path.resolve(docsRoot, "../..");
const nextBinary = path.join(repoRoot, "node_modules", ".bin", "next");
const tempRoot = path.join(repoRoot, "tmp");

await mkdir(tempRoot, { recursive: true });
const ogStage = await mkdtemp(path.join(tempRoot, "openpost-docs-og-"));
const activeChildren = new Set();
let shuttingDown = false;

function terminateActiveChildren(signal = "SIGTERM") {
  for (const child of activeChildren) {
    try {
      child.kill(signal);
    } catch {
      // Child already exited.
    }
  }
}

async function stopActiveChildren(signal = "SIGTERM", graceMs = 3000) {
  if (activeChildren.size === 0) return;
  terminateActiveChildren(signal);
  const children = [...activeChildren];
  const allExited = Promise.allSettled(children.map((child) => child.exited));
  const timedOut = await Promise.race([
    allExited.then(() => false),
    new Promise((resolve) => setTimeout(() => resolve(true), graceMs)),
  ]);
  if (timedOut && activeChildren.size > 0) {
    terminateActiveChildren("SIGKILL");
    await Promise.race([
      Promise.allSettled([...activeChildren].map((child) => child.exited)),
      new Promise((resolve) => setTimeout(resolve, 500)),
    ]);
  }
}

const signalExitCodes = {
  SIGHUP: 129,
  SIGINT: 130,
  SIGTERM: 143,
};

for (const [signal, exitCode] of Object.entries(signalExitCodes)) {
  process.on(signal, () => {
    if (shuttingDown) return;
    shuttingDown = true;
    void (async () => {
      await stopActiveChildren(signal);
      try {
        rmSync(ogStage, { recursive: true, force: true });
      } catch {
        // Best-effort cleanup on signal termination.
      }
      process.exit(exitCode);
    })();
  });
}

async function runParallel(tasks) {
  const running = tasks.map(({ label, cmd, cwd = docsRoot }) => {
    const child = Bun.spawn(cmd, {
      cwd,
      env: process.env,
      stdout: "inherit",
      stderr: "inherit",
    });
    activeChildren.add(child);
    return { label, child };
  });

  let firstFailure = null;
  await Promise.all(
    running.map(async ({ label, child }) => {
      try {
        const code = await child.exited;
        activeChildren.delete(child);
        if (code !== 0 && !firstFailure) {
          firstFailure = new Error(`${label} exited with code ${code}`);
          terminateActiveChildren("SIGTERM");
        }
      } catch (error) {
        activeChildren.delete(child);
        if (!firstFailure) {
          firstFailure = error;
          terminateActiveChildren("SIGTERM");
        }
      }
    }),
  );

  if (firstFailure) throw firstFailure;
}

try {
  // Remove any stale `public/og` from `next dev` so `next export` does not copy
  // 718 PNGs twice; generate fresh social images concurrently with `next build`
  // and atomically move them into `out/og`.
  await rm(path.join(docsRoot, "public", "og"), { recursive: true, force: true });

  await runParallel([
    {
      label: "generate-social-images",
      cmd: [
        "bun",
        "../../scripts/generate-social-images.mjs",
        "--surface",
        "docs",
        "--out",
        ogStage,
      ],
    },
    {
      label: "next build",
      cmd: [nextBinary, "build"],
    },
  ]);

  const outOg = path.join(docsRoot, "out", "og");
  await rm(outOg, { recursive: true, force: true });
  await rename(ogStage, outOg);

  // Run TypeScript checks after `next build` so `.next/types/routes.d.ts` and
  // `.next/types/root-params.d.ts` exist even on clean checkouts, overlapped
  // with agent-surface generation and social metadata verification.
  await runParallel([
    {
      label: "bun check",
      cmd: ["bun", "check", "--no-script"],
    },
    {
      label: "generate-agent-surfaces",
      cmd: ["bun", "../../scripts/generate-agent-surfaces.mjs", "--surface", "documentation"],
    },
    {
      label: "check-social-metadata-output",
      cmd: ["bun", "scripts/check-social-metadata-output.mjs"],
    },
  ]);
} finally {
  await stopActiveChildren("SIGTERM");
  await rm(ogStage, { recursive: true, force: true });
}
