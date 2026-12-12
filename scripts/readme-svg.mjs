import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

export const MODES = ["light", "dark"];

export function escapeXML(value) {
  return String(value).replace(
    /[&<>"']/g,
    (character) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&apos;",
      })[character],
  );
}

export async function writeSvgs(outputDir, names, render) {
  await mkdir(outputDir, { recursive: true });
  await Promise.all(
    names.flatMap((name) =>
      MODES.map((mode) =>
        writeFile(resolve(outputDir, `${name}-${mode}.svg`), `${render(name, mode)}\n`),
      ),
    ),
  );
  return names.length * MODES.length;
}
