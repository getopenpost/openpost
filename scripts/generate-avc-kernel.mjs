// Compiles the AssemblyScript sources of the H.264 kernel into kernel-binary.ts. They are named .as
// so that TypeScript tools leave them alone.
import asc from "assemblyscript/asc";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const kernel = resolve(root, "apps/web/src/lib/video-editor/export/avc/kernel");
const target = join(kernel, "kernel-binary.ts");
/** As STATIC_PAGES in kernel/memory.ts, which allocates from there on. */
const STATIC_PAGES = 4;

const sources = new Map();
for (const name of await readdir(join(kernel, "assembly"))) {
  if (!name.endsWith(".as")) continue;
  sources.set(name.replace(/\.as$/, ".ts"), await readFile(join(kernel, "assembly", name), "utf8"));
}

let wasm;
const { error, stderr } = await asc.main(
  [
    "index.ts",
    ...["--outFile", "kernel.wasm", "-O3", "--converge", "--noAssert", "--zeroFilledMemory"],
    ...["--runtime", "stub", "--use", "abort=", "--disableWarning", "201"],
    ...["--importMemory", "--sharedMemory", "--initialMemory", `${STATIC_PAGES}`],
    ...["--maximumMemory", "65536"],
    ...["--enable", "simd", "--enable", "threads", "--enable", "bulk-memory"],
  ],
  {
    readFile: (name) => sources.get(name) ?? null,
    writeFile: (name, contents) => {
      if (name === "kernel.wasm") wasm = contents;
    },
    listFiles: () => [],
  },
);
if (error) throw new Error(`The H.264 kernel does not compile.\n${stderr}`, { cause: error });

const memory = new WebAssembly.Memory({
  initial: STATIC_PAGES,
  maximum: 65536,
  shared: true,
});
const { instance } = await WebAssembly.instantiate(wasm, { env: { memory, growCoefs() {} } });
const [heapBase] = new Int32Array(memory.buffer, instance.exports.start(), 1);
if (heapBase > memory.buffer.byteLength) {
  throw new Error(`The kernel's own data takes ${heapBase} bytes: raise STATIC_PAGES.`);
}

const contents = `// Generated from assembly/ by scripts/generate-avc-kernel.mjs. Do not edit.
export const AVC_KERNEL =
	'${Buffer.from(wasm).toString("base64")}';
`;
if (!process.argv.includes("--check")) {
  await writeFile(target, contents);
  console.log(`Wrote ${wasm.length} bytes of WebAssembly, ${heapBase} bytes of static data.`);
} else if ((await readFile(target, "utf8")) !== contents) {
  console.error("kernel-binary.ts is stale. Run bun run --cwd apps/web generate:avc-kernel.");
  process.exit(1);
}
