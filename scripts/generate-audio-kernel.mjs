// Compiles the AssemblyScript of the audio DSP kernel into kernel-binary.ts. It is named .as so
// that TypeScript tools leave it alone.
import asc from "assemblyscript/asc";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const kernel = resolve(root, "apps/web/src/lib/video-editor/audio/audio-kernel");
const target = join(kernel, "kernel-binary.ts");
const sources = new Map();
for (const name of ["index", "fft", "loudness", "filters"])
  sources.set(`${name}.ts`, await readFile(join(kernel, `assembly/${name}.as`), "utf8"));

let wasm;
const { error, stderr } = await asc.main(
  [
    "index.ts",
    ...["--outFile", "kernel.wasm", "-O3", "--converge", "--noAssert"],
    ...["--runtime", "stub", "--use", "abort=", "--importMemory", "--initialMemory", "1"],
    ...["--enable", "simd", "--enable", "bulk-memory"],
  ],
  {
    readFile: (name) => sources.get(name) ?? null,
    writeFile: (name, contents) => {
      if (name === "kernel.wasm") wasm = contents;
    },
    listFiles: () => [],
  },
);
if (error)
  throw new Error(`The audio kernel does not compile.\n${stderr}`, {
    cause: error,
  });

const contents = `// Generated from assembly/ by scripts/generate-audio-kernel.mjs. Do not edit.
export const AUDIO_KERNEL =
	'${Buffer.from(wasm).toString("base64")}';
`;
if (!process.argv.includes("--check")) {
  await writeFile(target, contents);
  console.log(`Wrote ${wasm.length} bytes of WebAssembly.`);
} else if ((await readFile(target, "utf8")) !== contents) {
  console.error("kernel-binary.ts is stale. Run bun run --cwd apps/web generate:audio-kernel.");
  process.exit(1);
}
