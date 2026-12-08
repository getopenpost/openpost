import type { Page } from "@playwright/test";

/**
 * Resolves once the page's scripts have taken over. The header keeps its theme
 * switch disabled until then, so this does not depend on how fast the machine is.
 */
export async function waitForHydration(page: Page) {
  await page
    .locator('header.marketing-nav button[aria-label$=" theme"]:not([disabled])')
    .first()
    .waitFor({ state: "attached", timeout: 30_000 });
}

export async function dismissTelemetryConsent(page: Page) {
  await waitForHydration(page);
  const consent = page.getByTestId("telemetry-consent");
  await consent.waitFor({ state: "visible", timeout: 2_000 }).catch(() => undefined);
  if (await consent.isVisible()) {
    await consent.getByRole("button", { name: "Decline", exact: true }).click();
  }
}
