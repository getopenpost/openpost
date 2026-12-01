import { pdfPreviewAssets } from "./pdf-assets.ts";
import { defineBrowserCommand, playwright } from "@vitest/browser-playwright";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import type { CDPSession, Page } from "playwright";
import { defineConfig } from "vitest/config";

const touchSessions = new WeakMap<Page, CDPSession>();
const chromiumExecutablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;

export default defineConfig({
  plugins: [svelte(), pdfPreviewAssets()],
  // Discover the page-shell icon before browser tests start, avoiding a mid-run reload.
  optimizeDeps: { include: ["@lucide/svelte/icons/globe"] },
  test: {
    browser: {
      enabled: true,
      commands: {
        // Touch emulation makes `(pointer: coarse)` match, so the 44px touch sizes can be measured.
        setCoarsePointer: defineBrowserCommand(async ({ page }, coarse: boolean) => {
          let session = touchSessions.get(page);
          if (!session) {
            session = await page.context().newCDPSession(page);
            touchSessions.set(page, session);
          }
          await session.send("Emulation.setTouchEmulationEnabled", {
            enabled: coarse,
            maxTouchPoints: 1,
          });
        }),
        // Forced-colours mode drops shadows and backgrounds; Playwright emulates it per page.
        setForcedColors: defineBrowserCommand(async ({ page }, forced: boolean) => {
          await page.emulateMedia({ forcedColors: forced ? "active" : null });
        }),
      },
      provider: playwright({
        launchOptions: chromiumExecutablePath
          ? { executablePath: chromiumExecutablePath }
          : undefined,
      }),
      instances: [{ browser: "chromium", headless: true }],
    },
    expect: { requireAssertions: true },
    include: ["src/**/*.svelte.{test,spec}.{js,ts}"],
  },
});
