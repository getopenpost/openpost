// From packages/ui run bun x vitest run.
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { createRequire } from "node:module";
import { defineConfig } from "vitest/config";

// Use the browser toolchain owned by the web consumer, against UI source.
const web = createRequire(new URL("../../apps/web/package.json", import.meta.url));
const { default: tailwindcss } = await import(web.resolve("@tailwindcss/vite"));
const { playwright } = await import(web.resolve("@vitest/browser-playwright"));

export default defineConfig({
  plugins: [svelte(), tailwindcss()],
  test: {
    include: ["tests/*.browser.test.ts"],
    browser: {
      enabled: true,
      headless: true,
      screenshotFailures: false,
      provider: playwright({ contextOptions: { hasTouch: true, reducedMotion: "reduce" } }),
      instances: [{ browser: "chromium" }],
      viewport: { width: 320, height: 780 },
    },
  },
});
