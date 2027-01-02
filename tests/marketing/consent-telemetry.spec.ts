import { expect, test, type Page } from "@playwright/test";
import { gunzipSync } from "node:zlib";
import { waitForHydration } from "./helpers";

const posthogConfigPath = /\/array\/[^/]+\/config(?:\?|$)/;
const posthogIngestPath = /\/(?:e|batch)(?:\/|\?|$)/;
const posthogAuxiliaryPath = /\/(?:array\/[^/]+\/config(?:\.js)?|flags\/|static\/.*web-vitals\.js)/;

function isPostHogRequest(url: string, method: string): boolean {
  const { pathname } = new URL(url);
  if (posthogIngestPath.test(pathname)) return method === "POST";
  return posthogAuxiliaryPath.test(pathname);
}

async function stubPostHog(page: Page) {
  const views: Array<{ path?: string; $current_url?: string }> = [];
  await page.route(/\/array\/[^/]+\/config(?:\.js)?(?:\?|$)/, (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname.endsWith(".js")) {
      return route.fulfill({ contentType: "application/javascript", body: "void 0;" });
    }
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        supportedCompression: ["gzip-js"],
        hasFeatureFlags: false,
      }),
    });
  });
  await page.route("**/flags/**", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        featureFlags: {},
        errorsWhileComputingFlags: false,
      }),
    }),
  );
  await page.route("**/static/**/web-vitals.js*", (route) =>
    route.fulfill({ contentType: "application/javascript", body: "void 0;" }),
  );
  await page.route(posthogIngestPath, (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const body = route.request().postDataBuffer();
    if (body && body.length > 0) {
      const bytes = body[0] === 31 && body[1] === 139 ? gunzipSync(body) : body;
      const text = bytes.toString();
      const compression = new URL(route.request().url()).searchParams.get("compression");
      const encoded = text.startsWith("data=") ? new URLSearchParams(text).get("data") : null;
      const payload = JSON.parse(
        encoded || compression === "base64"
          ? Buffer.from(encoded ?? text, "base64").toString()
          : text,
      );
      const events = Array.isArray(payload) ? payload : (payload.batch ?? [payload]);
      for (const event of events) {
        if (event.event === "$pageview") views.push(event.properties);
      }
    }
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: '{"status":1}',
    });
  });
  return { views };
}

test.describe("cookie consent", () => {
  for (const [label, preference] of [
    ["Decline", "off"],
    ["Accept", "persistent"],
    ["Use cookie-free analytics", "cookieless"],
  ] as const) {
    test(`cookie choice ${label} persists and can be changed`, async ({ page, context }) => {
      // Two full page loads of about 260 files each.
      test.setTimeout(60_000);
      // Defer page.route() until consent is granted so initial loads keep the
      // browser cache enabled and avoid CDP interception on ~260 static assets.
      let posthogAllowed = false;
      const unexpectedPostHogRequests: string[] = [];
      page.on("request", (request) => {
        if (!posthogAllowed && isPostHogRequest(request.url(), request.method())) {
          unexpectedPostHogRequests.push(`${request.method()} ${request.url()}`);
        }
      });

      await page.goto("/", { waitUntil: "domcontentloaded" });
      await waitForHydration(page);
      const banner = page.getByTestId("telemetry-consent");
      await expect(banner).toBeVisible();
      expect(unexpectedPostHogRequests).toEqual([]);

      if (preference === "cookieless")
        await banner.getByText("More options", { exact: true }).click();
      const initialChoice = banner.getByRole("button", { name: label, exact: true });
      if (preference === "off") {
        await initialChoice.click();
      } else {
        posthogAllowed = true;
        await stubPostHog(page);
        // Both persistent and cookieless choices dynamically import posthog-js and
        // flip BrowserTelemetry.configured only once sdk.init() completes. Wait for
        // PostHog's initial remote-config fetch so Decline deterministically sees
        // configured === true and triggers window.location.reload().
        await Promise.all([page.waitForResponse(posthogConfigPath), initialChoice.click()]);
      }
      await expect(banner).toBeHidden();
      expect(
        (await context.cookies()).find((cookie) => cookie.name === "openpost_analytics")?.value,
      ).toBe(`v2%3A${preference}`);
      await page.getByRole("button", { name: "Cookie preferences", exact: true }).click();
      await expect(banner).toBeVisible();
      await banner.getByRole("button", { name: "Close", exact: true }).click();
      await expect(
        page.getByRole("button", { name: "Cookie preferences", exact: true }),
      ).toBeFocused();
      await page.keyboard.press("Enter");
      if (preference === "cookieless")
        await banner.getByText("More options", { exact: true }).click();
      await expect(banner.getByRole("button", { name: label, exact: true })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      const nextPreference = preference === "off" ? "persistent" : "off";
      const nextChoice = banner.getByRole("button", {
        name: preference === "off" ? "Accept" : "Decline",
        exact: true,
      });
      if (preference === "off") {
        posthogAllowed = true;
        await stubPostHog(page);
        await nextChoice.click();
        await expect(banner).toBeHidden();
        expect(
          (await context.cookies()).find((cookie) => cookie.name === "openpost_analytics")?.value,
        ).toBe(`v2%3A${nextPreference}`);
        await page.reload({ waitUntil: "domcontentloaded" });
      } else {
        // Revoking an initialized SDK choice calls window.location.reload() in
        // BrowserTelemetry.setPreference(). Wait for that reload instead of firing
        // a second overlapping page.reload() on top of it.
        await Promise.all([page.waitForEvent("domcontentloaded"), nextChoice.click()]);
        posthogAllowed = false;
      }
      await waitForHydration(page);
      expect(
        (await context.cookies()).find((cookie) => cookie.name === "openpost_analytics")?.value,
      ).toBe(`v2%3A${nextPreference}`);
      await expect(banner).toBeHidden();
      expect(unexpectedPostHogRequests).toEqual([]);
    });
  }
});

test.describe("telemetry pages", () => {
  for (const path of ["/"]) {
    test(`analytics records a direct visit and reload of ${path}`, async ({ page }) => {
      // Two full page loads, each followed by a wait for the deferred analytics.
      test.setTimeout(60_000);
      // PostHog filters automation. Exercise a consenting human visitor while
      // keeping the production bot filter enabled.
      await page.addInitScript(() => {
        Object.defineProperty(navigator, "webdriver", { get: () => false });
        Object.defineProperty(navigator, "userAgentData", {
          get: () => undefined,
        });
      });
      // Consent is explicit in this fixture. No production ingestion is reachable.
      await page.goto(`${path}?token=must-not-be-collected#private-fragment`, {
        waitUntil: "domcontentloaded",
      });
      await waitForHydration(page);
      const banner = page.getByTestId("telemetry-consent");
      await expect(banner).toBeVisible();
      const { views } = await stubPostHog(page);
      await banner.getByRole("button", { name: "Accept", exact: true }).click();
      await expect.poll(() => views.length, { timeout: 20000 }).toBe(1);
      expect(views[0].path).toBe(path);
      expect(new URL(views[0].$current_url!).pathname).toBe(path);
      expect(views[0].$current_url).not.toContain("must-not-be-collected");
      await page.reload({ waitUntil: "domcontentloaded" });
      await waitForHydration(page);
      await expect.poll(() => views.length, { timeout: 20000 }).toBe(2);
      expect(views[1].path).toBe(path);
    });
  }
});
