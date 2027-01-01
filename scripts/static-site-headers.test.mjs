import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const everyPage = {
  "Strict-Transport-Security": "max-age=31536000",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "SAMEORIGIN",
  "Referrer-Policy": "strict-origin-when-cross-origin",
};

for (const file of [
  "apps/marketing/static/_headers",
  "apps/docs/public/_headers",
  "apps/ui-site/static/_headers",
]) {
  test(`${file} protects every page`, async () => {
    const lines = (await readFile(new URL(`../${file}`, import.meta.url), "utf8")).split("\n");
    const rule = lines.slice(lines.indexOf("/*") + 1);
    const end = rule.findIndex((line) => !line.startsWith("  "));
    const headers = Object.fromEntries(
      rule.slice(0, end).map((line) => {
        const [name, ...value] = line.trim().split(": ");
        return [name, value.join(": ")];
      }),
    );
    assert.deepEqual(headers, everyPage);
  });
}
