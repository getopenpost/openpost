import { expect, test, type BrowserContext, type Page, type Request } from "@playwright/test";
import { gunzipSync } from "node:zlib";

const analytics = "https://analytics.example.test";
const token = "phc_browser_fixture";

type RecordedEvent = { type: number; data: unknown };

function readBody(body: Buffer | null): { event: string; properties: Record<string, unknown> }[] {
  if (!body) return [];
  const text = (body[0] === 31 && body[1] === 139 ? gunzipSync(body) : body).toString();
  const payload = JSON.parse(text);
  return Array.isArray(payload) ? payload : (payload.batch ?? [payload]);
}

/** PostHog compresses parts of an event on their own, as text with one character per byte. */
function readPart(value: unknown): unknown {
  if (typeof value === "string" && value.startsWith("\u001f\u008b"))
    return JSON.parse(gunzipSync(Buffer.from(value, "latin1")).toString());
  if (Array.isArray(value)) return value.map(readPart);
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([key, part]) => [key, readPart(part)]));
  return value;
}

async function analyticsServer(page: Page) {
  const recorded: RecordedEvent[] = [];
  const pageViews: string[] = [];
  const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*" };
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "webdriver", { get: () => false });
    Object.defineProperty(navigator, "userAgentData", { get: () => undefined });
  });
  await page.route("**/api/v1/telemetry/config", (route) =>
    route.fulfill({
      json: {
        enabled: true,
        project_token: token,
        api_host: analytics,
        environment: "test",
        edition: "cloud",
      },
    }),
  );
  await page.route(`${analytics}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    const config = {
      sessionRecording: { endpoint: "/s/", consoleLogRecordingEnabled: false },
      supportedCompression: ["gzip-js"],
      hasFeatureFlags: false,
    };
    if (path.endsWith("/config.js"))
      return route.fulfill({
        contentType: "application/javascript",
        body: `window._POSTHOG_REMOTE_CONFIG={"${token}":{config:${JSON.stringify(config)},siteApps:[]}}`,
      });
    if (path.endsWith("/config")) return route.fulfill({ headers: cors, json: config });
    if (path.endsWith(".js"))
      return route.fulfill({ contentType: "application/javascript", body: "void 0" });
    for (const event of readBody(route.request().postDataBuffer())) {
      if (event.event === "$pageview") pageViews.push(String(event.properties.path));
      if (event.event === "$snapshot")
        recorded.push(...(readPart(event.properties.$snapshot_data) as RecordedEvent[]));
    }
    return route.fulfill({ headers: cors, json: { status: 1 } });
  });
  return { recorded, pageViews };
}

function chose(context: BrowserContext, baseURL: string | undefined, value: string) {
  return context.addCookies([{ name: "openpost_analytics", value, url: baseURL! }]);
}

const agent = {
  userAgent:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
};

test.describe("page recordings", () => {
  test.use(agent);

  test("show the sign-up page without anything the person typed or was sent", async ({
    page,
    context,
    baseURL,
  }) => {
    await chose(context, baseURL, "v2%3Apersistent");
    const { recorded } = await analyticsServer(page);
    await page.goto("/register?redirect=%2Finvitations%2Fsecret-invitation");
    await page.getByLabel("Email", { exact: true }).fill("ana.reis@example.com");
    await page.locator("#password").fill("correct horse battery");
    await page.getByLabel("Email", { exact: true }).click();

    // A full picture of the page (2), then what happened on it (3).
    await expect
      .poll(() => [2, 3].every((type) => recorded.some((event) => event.type === type)), {
        timeout: 20_000,
      })
      .toBe(true);
    // The recorder sends in batches; leaving the page sends the rest.
    await page.goto("/login");
    const sent = JSON.stringify(recorded);
    expect(sent).toContain("Password");
    expect(sent).not.toContain("ana.reis");
    expect(sent).not.toContain("correct horse");
    expect(sent).not.toContain("secret-invitation");
  });

  for (const [who, choice, path] of [
    ["who accepted before recordings existed", "v1%3Apersistent", "/register"],
    ["who chose cookie-free analytics", "v2%3Acookieless", "/register"],
    ["on a page that is never recorded", "v2%3Apersistent", "/login"],
  ] as const) {
    test(`never record someone ${who}`, async ({ page, context, baseURL }) => {
      await chose(context, baseURL, choice);
      const { recorded, pageViews } = await analyticsServer(page);
      const scripts: Request[] = [];
      page.on("request", (script) => {
        if (script.resourceType() === "script") scripts.push(script);
      });
      await page.goto(path);
      await expect.poll(() => pageViews, { timeout: 20_000 }).toContain(path);
      // The page asks for the recorder along with its view, so one that is wanted is among these.
      await Promise.all(scripts.map(async (script) => (await script.response())?.finished()));
      await page.mouse.move(40, 40);
      await page.mouse.move(400, 300);
      // Leaving sends what a recorder still holds, ahead of the next page's view.
      await page.goto("/forgot-password");
      await expect.poll(() => pageViews, { timeout: 20_000 }).toContain("/forgot-password");
      expect(recorded).toEqual([]);
    });
  }
});
