import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import lockfile from "proper-lockfile";

const packageRoot = fileURLToPath(new URL("..", import.meta.url));
const require = createRequire(import.meta.url);

function spawnAsync(command, args, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, options);
    child.once("error", reject);
    child.once("close", (code, signal) => {
      if (code === 0) return resolve();
      reject(new Error(`${command} failed with ${signal ?? `exit code ${code}`}`));
    });
  });
}

function resolveTsgoTools() {
  const inputDir = path.join(packageRoot, "src/lib");
  const tsconfigPath = path.join(packageRoot, "tsconfig.json");
  if (!existsSync(inputDir) || !existsSync(tsconfigPath)) return null;
  try {
    const tsNativePkg = require.resolve("@typescript/native/package.json");
    const tsgoBin = path.join(path.dirname(tsNativePkg), "bin/tsc");
    if (!existsSync(tsgoBin)) return null;
    const shimsPath = require.resolve("svelte2tsx/svelte-shims-v4.d.ts");
    const jsxPath = require.resolve("svelte2tsx/svelte-jsx-v4.d.ts");
    const svelteHtmlPath = path.join(
      path.dirname(require.resolve("svelte/package.json")),
      "svelte-html.d.ts",
    );
    return { inputDir, tsconfigPath, tsgoBin, shimsPath, jsxPath, svelteHtmlPath };
  } catch {
    return null;
  }
}

async function walkFiles(dir, base = dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const results = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await walkFiles(full, base)));
    } else if (entry.isFile()) {
      results.push(path.relative(base, full));
    }
  }
  return results;
}

function resolveLibAliases(filePath, content) {
  if (!content.includes("$lib")) return content;
  const fromDir = path.posix.dirname(filePath.split(path.sep).join("/"));
  return content.replace(
    /(from\s+['"]|import\s*\(\s*['"])\$lib(\/[^'"]*)?(['"])/g,
    (_, prefix, subpath = "", quote) => {
      let rel = path.posix.relative(fromDir, subpath.replace(/^\//, ""));
      if (!rel.startsWith(".")) rel = `./${rel}`;
      return `${prefix}${rel}${quote}`;
    },
  );
}

async function emitDeclarationsWithTsgo(tools) {
  const { svelte2tsx } = await import("svelte2tsx");
  const tempRoot = path.join(packageRoot, ".svelte-kit");
  const stageDir = path.join(tempRoot, "__tsgo_stage__");
  const dtsDir = path.join(tempRoot, "__tsgo_dts__");
  const stageTsconfigPath = path.join(tempRoot, "tsconfig.tsgo.json");

  await rm(stageDir, { recursive: true, force: true });
  await rm(dtsDir, { recursive: true, force: true });
  await mkdir(stageDir, { recursive: true });
  await mkdir(dtsDir, { recursive: true });

  const files = await walkFiles(tools.inputDir);
  const handwrittenDts = new Set();

  for (const relPath of files) {
    if (relPath.endsWith(".d.ts")) {
      handwrittenDts.add(relPath);
      continue;
    }
    const srcPath = path.join(tools.inputDir, relPath);
    if (relPath.endsWith(".svelte")) {
      const source = await readFile(srcPath, "utf8");
      const isTsFile = /<script\s+[^>]*?lang=('|")(ts|typescript)('|")/.test(source);
      const transformed = svelte2tsx(source, {
        filename: srcPath,
        isTsFile,
        mode: "dts",
        noSvelteComponentTyped: true,
      }).code;
      const destPath = path.join(stageDir, `${relPath}${isTsFile ? ".ts" : ".js"}`);
      await mkdir(path.dirname(destPath), { recursive: true });
      await writeFile(destPath, transformed);
    } else if (relPath.endsWith(".ts") || relPath.endsWith(".js") || relPath.endsWith(".json")) {
      const destPath = path.join(stageDir, relPath);
      await mkdir(path.dirname(destPath), { recursive: true });
      await copyFile(srcPath, destPath);
    }
  }

  const origTsconfig = JSON.parse(await readFile(tools.tsconfigPath, "utf8"));
  const stageTsconfig = {
    compilerOptions: {
      ...origTsconfig.compilerOptions,
      types: [],
      noEmit: false,
      declaration: true,
      emitDeclarationOnly: true,
      declarationDir: dtsDir,
      rootDir: stageDir,
      paths: {
        $lib: [stageDir],
        "$lib/*": [path.join(stageDir, "*")],
      },
    },
    include: [path.join(stageDir, "**/*")],
    files: [tools.shimsPath, tools.jsxPath, tools.svelteHtmlPath],
  };
  await writeFile(stageTsconfigPath, JSON.stringify(stageTsconfig, null, 2));

  await spawnAsync(tools.tsgoBin, ["-p", stageTsconfigPath], {
    cwd: packageRoot,
    stdio: "inherit",
  });

  return { stageDir, dtsDir, stageTsconfigPath, handwrittenDts };
}

async function copyDeclarationsToDist(dtsDir, distDir, handwrittenDts) {
  const dtsFiles = await walkFiles(dtsDir);
  await Promise.all(
    dtsFiles.map(async (relPath) => {
      if (handwrittenDts.has(relPath)) return;
      const srcPath = path.join(dtsDir, relPath);
      const destPath = path.join(distDir, relPath);
      await mkdir(path.dirname(destPath), { recursive: true });
      const content = await readFile(srcPath, "utf8");
      const resolved = resolveLibAliases(relPath, content);
      await writeFile(destPath, resolved);
    }),
  );
}

// Root checks and the public-site build use separate Turbo processes.
// Allow ten minutes for the output owner on slow build hosts.
const release = await lockfile.lock(packageRoot, {
  retries: { retries: 1200, factor: 1, minTimeout: 500, maxTimeout: 500 },
});
try {
  // The lockfile heartbeat must keep running while the child writes outputs.
  const tsgoTools = resolveTsgoTools();
  if (!tsgoTools) {
    await spawnAsync("svelte-package", [], { cwd: packageRoot, stdio: "inherit" });
  } else {
    let tsgoResult;
    try {
      const [, dts] = await Promise.all([
        spawnAsync("svelte-package", ["--types", "false"], {
          cwd: packageRoot,
          stdio: "inherit",
        }),
        emitDeclarationsWithTsgo(tsgoTools),
      ]);
      tsgoResult = dts;
      await copyDeclarationsToDist(dts.dtsDir, path.join(packageRoot, "dist"), dts.handwrittenDts);
    } finally {
      const tempRoot = path.join(packageRoot, ".svelte-kit");
      await Promise.all([
        rm(tsgoResult?.stageDir ?? path.join(tempRoot, "__tsgo_stage__"), {
          recursive: true,
          force: true,
        }),
        rm(tsgoResult?.dtsDir ?? path.join(tempRoot, "__tsgo_dts__"), {
          recursive: true,
          force: true,
        }),
        rm(tsgoResult?.stageTsconfigPath ?? path.join(tempRoot, "tsconfig.tsgo.json"), {
          force: true,
        }),
      ]);
    }
  }
} finally {
  await release();
}
