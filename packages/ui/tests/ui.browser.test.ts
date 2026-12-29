import { test } from "vitest";

if (typeof document === "undefined") {
  const { execFileSync } = await import("node:child_process");
  test("shared components in Chromium", () => {
    execFileSync("bun", ["x", "vitest", "run", "--config", "vitest.config.ts"], {
      cwd: new URL("..", import.meta.url),
      stdio: "inherit",
      timeout: 90000,
    });
  }, 95000);
} else {
  await import("./interaction.browser.js");
}
