import { chmod, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { brotliCompress, constants, gzip } from "node:zlib";
import { promisify } from "node:util";
import { dirname, extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { optionValue } from "./cli-option.mjs";

const brotli = promisify(brotliCompress);
const gzipFile = promisify(gzip);
const scriptDirectory = dirname(fileURLToPath(import.meta.url));
export const defaultPublicDirectory = resolve(scriptDirectory, "../apps/web/build");
const textExtensions = new Set([".css", ".js", ".json", ".mjs", ".svg", ".webmanifest"]);
// WebAssembly runtimes are tens of megabytes and shrink about sixfold with Brotli,
// which every browser accepts over HTTPS. Gzip copies would only grow the binary.
const brotliOnlyExtensions = new Set([".wasm"]);
const minimumBytes = 1024;

async function filesBelow(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const pathname = resolve(directory, entry.name);
      return entry.isDirectory() ? filesBelow(pathname) : [pathname];
    }),
  );
  return nested.flat();
}

export async function precompressDirectory(publicDirectory = defaultPublicDirectory) {
  const files = await filesBelow(publicDirectory);
  const candidates = [];
  for (const pathname of files) {
    const extension = extname(pathname);
    if (!textExtensions.has(extension) && !brotliOnlyExtensions.has(extension)) continue;
    if ((await stat(pathname)).size < minimumBytes) continue;
    candidates.push(pathname);
  }

  let sourceBytes = 0;
  let brotliBytes = 0;
  let gzipBytes = 0;
  const outputs = [];
  for (const pathname of candidates.sort()) {
    const source = await readFile(pathname);
    const text = textExtensions.has(extname(pathname));
    const [brotliOutput, gzipOutput] = await Promise.all([
      brotli(source, {
        params: {
          [constants.BROTLI_PARAM_QUALITY]: 9,
          [constants.BROTLI_PARAM_MODE]: text
            ? constants.BROTLI_MODE_TEXT
            : constants.BROTLI_MODE_GENERIC,
          [constants.BROTLI_PARAM_SIZE_HINT]: source.length,
        },
      }),
      text ? gzipFile(source, { level: 9 }) : null,
    ]);
    await writeFile(`${pathname}.br`, brotliOutput);
    outputs.push(`${pathname}.br`);
    if (gzipOutput) {
      await writeFile(`${pathname}.gz`, gzipOutput);
      outputs.push(`${pathname}.gz`);
      gzipBytes += gzipOutput.length;
    }
    sourceBytes += source.length;
    brotliBytes += brotliOutput.length;
  }

  // Turbo restores regular files as 0644, so the uncached artifact must use the same mode.
  for (const pathname of [...files, ...outputs]) {
    await chmod(pathname, 0o644);
  }

  return {
    candidates: candidates.length,
    sourceBytes,
    brotliBytes,
    gzipBytes,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const requestedDirectory = optionValue("--directory");
  const result = await precompressDirectory(
    requestedDirectory ? resolve(process.cwd(), requestedDirectory) : defaultPublicDirectory,
  );
  const formatMiB = (bytes) => `${(bytes / 1024 / 1024).toFixed(2)} MiB`;
  console.log(
    `Precompressed ${result.candidates} assets: ${formatMiB(result.sourceBytes)} source, ` +
      `${formatMiB(result.brotliBytes)} Brotli, ${formatMiB(result.gzipBytes)} gzip.`,
  );
}
