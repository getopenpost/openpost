import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { parseChangelog } from "../../packages/changelog/src/index.js";
import { plainText, presentRelease, releaseDemo } from "../../packages/changelog/src/release-items";
import { dismissTelemetryConsent } from "./helpers";

test.describe("marketing", () => {
  test("marketing index links to the app and documentation", async ({ page }) => {
    await page.goto("/");

    await expect(page).toHaveTitle("OpenPost - Social media content and scheduling for founders");
    await expect(
      page.getByRole("link", { name: "Start free trial", exact: true }).first(),
    ).toHaveAttribute("href", "https://app.openpo.st/register?plan=founder&billing_period=monthly");
    await expect(
      page.getByRole("link", { name: "Help centre", exact: true }).first(),
    ).toHaveAttribute("href", "https://openpo.st/docs/guides/quickstart");
  });

  test("retired marketing pages and compatibility redirects stay removed", async ({ request }) => {
    for (const retiredPath of [
      "/self-hosted",
      "/open-source",
      "/compare",
      "/docs",
      "/docs/usage/accounts",
    ]) {
      expect((await request.get(retiredPath)).status(), retiredPath).toBe(404);
    }
  });

  test("pricing makes every plan selectable for monthly and annual billing", async ({ page }) => {
    const planCases = [
      {
        id: "founder",
        name: "Solo",
        monthly: "$29",
        annual: "$290",
        audience: "solo founders and creators",
      },
      {
        id: "team",
        name: "Team",
        monthly: "$59",
        annual: "$590",
        audience: "small teams publishing together",
      },
      {
        id: "agency",
        name: "Agency",
        monthly: "$99",
        annual: "$990",
        audience: "agencies managing client accounts",
      },
    ];
    await page.goto("/pricing");
    await dismissTelemetryConsent(page);
    await expect(page.getByRole("link", { name: "Start Solo", exact: true })).toBeInViewport({
      ratio: 1,
    });
    const selfHosted = page.getByRole("region", { name: "Self-hosted deployment" });
    await expect(selfHosted).toContainText("no software fee");
    await expect(selfHosted.getByRole("link", { name: "Self-hosting guide" })).toHaveAttribute(
      "href",
      "https://openpo.st/docs/self-hosting",
    );
    await page.getByText("Trial and billing details").click();
    await expect(
      page.getByText("Paddle is the Merchant of Record", { exact: false }),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: "Refund policy", exact: true })).toHaveAttribute(
      "href",
      "/refunds",
    );
    await expect(page.getByRole("link", { name: "Billing settings", exact: true })).toHaveAttribute(
      "href",
      "https://app.openpo.st/settings?tab=billing#billing",
    );
    await expect(page.locator('[role="status"][aria-live="polite"]')).toHaveCount(1);
    for (const billing of ["monthly", "annual"] as const) {
      await page
        .getByRole("button", { name: billing === "monthly" ? "Monthly" : /^Yearly/ })
        .click();
      for (const plan of planCases) {
        const card = page.locator(`[data-plan-id="${plan.id}"]`);
        await expect(card.getByRole("heading", { name: plan.name, exact: true })).toBeVisible();
        await expect(card).toContainText(`Best for ${plan.audience}.`);
        await expect(
          card.getByRole("link", { name: `Start ${plan.name}`, exact: true }),
        ).toHaveAttribute(
          "href",
          `https://app.openpo.st/register?plan=${plan.id}&billing_period=${billing}`,
        );
        const price = card.locator(".price-line");
        await expect(price).toContainText(billing === "monthly" ? plan.monthly : plan.annual);
        await expect(price).toContainText(billing === "monthly" ? "/month" : "/year");
      }
    }
    await expect(page.getByRole("heading", { name: "Starter", exact: true })).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Pro", exact: true })).toHaveCount(0);
    await expect(page.getByText("AI writing and image alt text", { exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "message us" })).toHaveAttribute(
      "href",
      "/contact",
    );
    await page.setViewportSize({ width: 320, height: 720 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
  });

  for (const path of ["/agencies", "/pricing"]) {
    test(`${path} keeps plan choices in view with enlarged text`, async ({ page }) => {
      await page.setViewportSize({ width: 320, height: 720 });
      await page.goto(path);
      await dismissTelemetryConsent(page);
      await page.evaluate(async () => {
        document.documentElement.style.fontSize = "200%";
        await document.fonts.ready;
      });
      if (path === "/pricing") {
        const yearly = page.getByRole("button", { name: /Yearly/ });
        await yearly.click();
        await expect(yearly).toHaveAttribute("aria-pressed", "true");
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    });
  }

  test("a failed release demo can be retried without leaving the changelog", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    let requests = 0;
    await page.route("**/changelog-clips/*.mp4", (route) =>
      ++requests === 1 ? route.fulfill({ status: 404 }) : route.continue(),
    );
    await page.goto("/changelog");
    await dismissTelemetryConsent(page);
    const release = page.locator("article > details:has(a[aria-haspopup=dialog])").first();
    if ((await release.getAttribute("open")) === null) {
      await release.locator("summary").first().click();
    }
    const play = release.getByRole("link", { name: /^Play demo/ }).first();
    await play.scrollIntoViewIfNeeded();
    expect(requests).toBe(0);
    await play.click();
    const retry = page.getByRole("button", { name: /^Retry demo/ });
    await expect(retry).toBeVisible({ timeout: 4000 });
    await retry.press("Enter");
    const video = page.getByRole("dialog").locator("video");
    await expect.poll(() => video.evaluate((v) => v.currentTime)).toBeGreaterThan(0);
    expect(requests).toBeGreaterThan(1);
    await page.keyboard.press("Escape");
    await expect(play).toBeFocused();
  });

  test("release demos load on demand and open the matching note in one player", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    const fetched = new Set<string>();
    page.on("request", (request) => {
      if (request.url().endsWith(".mp4")) fetched.add(new URL(request.url()).pathname);
    });
    await page.goto("/changelog");
    await dismissTelemetryConsent(page);
    const gallery = page
      .getByRole("region", { name: /release demos/i, includeHidden: true })
      .filter({ has: page.locator("a:nth-of-type(2)") })
      .first();
    const release = page.locator("article").filter({ has: gallery });
    if (!(await gallery.isVisible())) await release.locator("summary").first().click();
    const tiles = gallery.getByRole("link");
    const first = await tiles.first().getAttribute("href");
    const second = await tiles.nth(1).getAttribute("href");
    expect(fetched.size).toBe(0);
    const jump = release
      .getByRole("listitem")
      .getByRole("link", { name: /^Play demo/ })
      .nth(1);
    await expect(jump).toHaveAttribute("href", second!);
    await jump.focus();
    await page.keyboard.press("Enter");
    const player = page.getByRole("dialog").locator("video");
    await expect(player).toHaveAttribute("src", second!);
    await expect.poll(() => [...fetched]).toEqual([second]);
    await page.keyboard.press("ArrowLeft");
    await expect(player).toHaveAttribute("src", first!);
    await page.keyboard.press("Escape");
    await expect(player).toHaveCount(0);
    await expect(jump).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  });

  test("public changelog is generated from the canonical release record", async ({ page }) => {
    const canonicalSection = parseChangelog(
      readFileSync(new URL("../../CHANGELOG.md", import.meta.url), "utf8"),
    ).find((section) => presentRelease(section.groups).userTotal > 0);
    const leadItem = canonicalSection && presentRelease(canonicalSection.groups).lead[0]?.items[0];
    if (!canonicalSection || !leadItem) {
      throw new Error("The canonical changelog has no user-facing entries");
    }

    // The pace chart renders its final frame immediately with reduced motion.
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/changelog");

    await expect(
      page
        .getByRole("heading", {
          name: /^(?:Unreleased|v\d+\.\d+\.\d+)$/,
        })
        .first(),
    ).toBeVisible();
    const canonicalLabel =
      canonicalSection.label === "Unreleased" ? "Unreleased" : `v${canonicalSection.label}`;
    const section = page.locator("article").filter({
      has: page.getByRole("heading", { name: canonicalLabel, exact: true }),
    });
    const headings = await section
      .locator(".release-body > .change-group > .kind")
      .allTextContents();
    expect(headings).toEqual([...new Set(headings)]);
    const firstItem = section.getByRole("listitem").first();
    await expect(firstItem).toHaveText(
      plainText(releaseDemo(leadItem) ? leadItem.slice(0, -1) : leadItem).trim(),
    );
    await expect(firstItem).toBeVisible();
    await expect(section).not.toContainText("**");
    await expect(section).not.toContainText("`");
    const fullChangelog = page.getByRole("link", { name: "Full changelog" });
    await expect(fullChangelog).toHaveCount(1);
    await expect(fullChangelog).toHaveAttribute(
      "href",
      "https://github.com/getopenpost/openpost/blob/main/CHANGELOG.md",
    );

    const older = page.locator('article[id^="v"]').nth(1);
    const anchor = await older.getAttribute("id");
    await page.goto("about:blank");
    await page.goto(`/changelog#${anchor}`);
    await expect(older.locator("details").first()).toHaveAttribute("open", "");
    await expect(older.getByRole("heading").first()).toBeInViewport();
  });
});

test.describe("stale navigation", () => {
  test("recovers a failed route import during initial hydration", async ({ page }) => {
    let failedImports = 0;
    let documents = 0;
    page.on("request", (request) => {
      if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents++;
    });
    await page.route("**/_app/immutable/nodes/*.js", async (route) => {
      // Root layout and error nodes are eager imports; expire only the page node.
      // A 404 stands in for an asset from a previous deployment that the host no
      // longer serves. The follow-up probe sees the live asset again, which the
      // recovery policy treats as a transient failure worth one bounded reload.
      if (!/\/(0|1)\.[^/]+\.js$/.test(route.request().url()) && failedImports === 0) {
        failedImports++;
        await route.fulfill({ status: 404, body: "Not found" });
        return;
      }
      await route.continue();
    });
    await page.goto("/pricing");
    await expect.poll(() => failedImports).toBe(1);
    await expect.poll(() => documents).toBe(2);
    await expect(page.getByRole("heading", { name: "Page unavailable" })).toHaveCount(0);
    await expect(page).toHaveURL(/\/pricing\/?$/);
    await dismissTelemetryConsent(page);
    const yearly = page.getByRole("button", { name: /^Yearly/ });
    await yearly.click();
    await expect(yearly).toHaveAttribute("aria-pressed", "true");
  });

  test("failed route imports preserve their cause and allow recovery", async ({ page }) => {
    // SvelteKit handles this rejection, so pageerror alone cannot detect the secondary crash.
    const debuggerSession = await page.context().newCDPSession(page);
    const exceptions: string[] = [];
    await debuggerSession.send("Debugger.enable");
    await debuggerSession.send("Debugger.setPauseOnExceptions", { state: "all" });
    debuggerSession.on("Debugger.paused", async (event) => {
      if (event.data?.description) exceptions.push(event.data.description);
      await debuggerSession.send("Debugger.resume");
    });
    await page.goto("/");
    await dismissTelemetryConsent(page);
    // Exhaust the automatic recovery budget to inspect the error the visitor would otherwise see briefly.
    await page.evaluate(() => {
      sessionStorage.setItem(
        "openpost:chunk-recovery:v1",
        JSON.stringify({ total: 3, perAsset: {} }),
      );
    });
    let dropped = true;
    await page.route("**/_app/immutable/nodes/*.js", (route) =>
      dropped ? route.abort("failed") : route.continue(),
    );
    await page.getByRole("link", { name: "Pricing", exact: true }).first().click();
    await expect(page.getByRole("heading", { name: "Page unavailable" })).toBeVisible();
    expect(exceptions.filter((error) => error.includes("universal"))).toEqual([]);
    expect(
      exceptions.some((error) => error.includes("Failed to fetch dynamically imported module")),
    ).toBe(true);
    dropped = false;
    await page.reload();
    await expect(page.getByRole("heading", { name: "Page unavailable" })).toHaveCount(0);
    await debuggerSession.detach();
  });
});

test.describe("docs route recovery", () => {
  test("known documentation URLs at the public root recover to their mounted pages", async ({
    request,
  }) => {
    for (const [from, to] of [
      ["/workflows", "/docs/workflows"],
      ["/workflows/examples/feed-digest", "/docs/workflows/examples/feed-digest"],
      [
        "/api-reference/editor-agent/save-editor-preference",
        "/docs/api-reference/editor-agent/save-editor-preference",
      ],
      ["/mcp/claude", "/docs/mcp/claude"],
      ["/guides/screenshot-templates", "/docs/guides/screenshot-templates"],
    ]) {
      const response = await request.get(from, { maxRedirects: 0 });
      expect(response.status(), from).toBe(301);
      expect(new URL(response.headers().location, response.url()).pathname).toBe(to);
    }
    expect((await request.get("/auth/profile", { maxRedirects: 0 })).status()).toBe(404);
    const markdown = await request.get("/tools/thread-splitter.md");
    expect(markdown.headers()["x-robots-tag"]).toBe("noindex");
    const html = await request.get("/tools/thread-splitter");
    expect(html.headers()["x-robots-tag"]).toBeUndefined();
    expect(await html.text()).toContain('content="index, follow"');
  });
});
