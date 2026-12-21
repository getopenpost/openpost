import { spawnSync } from "node:child_process";

// Format generated source strings through Bun's built-in formatter so generator
// scripts stay aligned with `bun fmt` without needing a separate npm formatter.
export function formatSource(filepath, source, options = {}) {
  const args = ["fmt", "--no-script", `--stdin-filepath=${filepath}`];
  if (options.config) {
    args.push("--config", options.config);
  } else {
    args.push("--no-config");
    if (options.printWidth !== undefined) {
      args.push(`--print-width=${options.printWidth}`);
    }
  }
  const result = spawnSync("bun", args, {
    input: source,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || "").trim();
    throw new Error(`bun fmt failed for ${filepath}${detail ? `: ${detail}` : ""}`);
  }
  return result.stdout;
}
