import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { dismissTelemetryConsent } from "./helpers";

test.describe("landing page", () => {
  test("feature cards and channel marks lead to their guides", async ({ page }) => {
    await page.goto("/");
    await dismissTelemetryConsent(page);
    const features = page.getByRole("region", { name: "Features", exact: true });
    for (const [name, href] of [
      ["Plan your week on one calendar", "https://openpo.st/docs/guides/scheduling"],
      ["Reply to comments from one inbox", "https://openpo.st/docs/guides/inbox"],
      ["See what actually got read", "https://openpo.st/docs/guides/analytics"],
      ["Turn every release into a draft you approve", "https://openpo.st/docs/workflows"],
      ["Let your AI assistant or terminal do the posting", "https://openpo.st/docs/automate"],
      ["Open Image Editor", "/tools/social-media-image-editor"],
      ["Open Video Editor", "/tools/social-media-video-editor"],
    ]) {
      const link = features.getByRole("link", { name, exact: true });
      await link.focus();
      await expect(link).toBeFocused();
      await expect(link).toHaveAttribute("href", href);
    }
    // The heading is the link, and the picture above it answers too.
    const calendar = features.getByRole("listitem").filter({ hasText: "Plan your week" });
    await calendar.scrollIntoViewIfNeeded();
    const picture = await calendar.getByRole("img").boundingBox();
    const card = await calendar.boundingBox();
    expect(
      await page.evaluate(
        ([x, y]) => document.elementFromPoint(x, y)?.closest("a")?.getAttribute("href"),
        [card!.x + card!.width / 2, Math.max(picture!.y, card!.y) + 120],
      ),
    ).toBe("https://openpo.st/docs/guides/scheduling");

    await page
      .getByRole("region", { name: /channels, one login to remember/ })
      .getByRole("link", { name: "Instagram publishing guide" })
      .click();
    await expect(page).toHaveURL(/\/platforms\/instagram$/);
  });

  test("the artwork's edge takes the page color in both schemes", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/");
    await dismissTelemetryConsent(page);
    // The last row of the edge is fully dissolved somewhere, so it holds the page color there.
    const edge = page.locator(".landscape canvas");
    const matches = () =>
      edge.evaluate((canvas: HTMLCanvasElement) => {
        const probe = document.createElement("canvas").getContext("2d")!;
        probe.fillStyle = getComputedStyle(document.body).backgroundColor;
        probe.fillRect(0, 0, 1, 1);
        const page = probe.getImageData(0, 0, 1, 1).data.join();
        const row = canvas
          .getContext("2d")!
          .getImageData(0, canvas.height - 1, canvas.width, 1).data;
        const inked = new Set<string>();
        for (let i = 0; i < row.length; i += 4)
          if (row[i + 3]) inked.add(row.slice(i, i + 4).join());
        return inked.size === 1 && inked.has(page);
      });
    await expect.poll(matches).toBe(true);
    await page
      .locator("header.marketing-nav")
      .getByRole("button", { name: "Use dark theme", exact: true })
      .click();
    await expect(page.locator("html")).toHaveClass(/\bdark\b/);
    await expect.poll(matches).toBe(true);
  });

  test("landing keeps trial terms and its tour accessible without JavaScript", async ({
    browser,
  }) => {
    const context = await browser.newContext({ javaScriptEnabled: false });
    const page = await context.newPage();
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Social media scheduling");
    await expect(page.getByText("14 days free. $0 today. Card required.").first()).toBeVisible();
    const tour = page.getByRole("group", { name: "Explore OpenPost" });
    await expect(tour).toBeVisible();
    for (const button of await tour.getByRole("button").all()) {
      await expect(button).toBeDisabled();
    }
    await expect(page.getByRole("link", { name: "Start your free trial" }).first()).toHaveAttribute(
      "href",
      /app\.openpo\.st\/register\?plan=founder/,
    );
    await expect(page.getByRole("link", { name: "Watch demo", exact: true })).toHaveAttribute(
      "href",
      /youtube\.com\/watch/,
    );
    await page.locator("summary").filter({ hasText: "How does the free trial work?" }).click();
    await expect(
      page.getByRole("region", { name: "Questions people ask first" }).locator("details[open]"),
    ).toContainText("14");
    await context.close();
  });

  for (const colorScheme of ["light", "dark"] as const) {
    test(`landing fits 320px in ${colorScheme} with reduced motion`, async ({ page }) => {
      await page.setViewportSize({ width: 320, height: 900 });
      await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      await page.goto("/");
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      if (colorScheme === "dark") await expect(page.locator("html")).toHaveClass(/dark/);
      else await expect(page.locator("html")).not.toHaveClass(/dark/);
      const productScreenshots = page
        .getByRole("region", { name: "OpenPost screenshot tour" })
        .locator('img[src^="/assets/screenshots/"]')
        .filter({ visible: true });
      await expect(productScreenshots).toHaveCount(1);
      for (const image of await productScreenshots.all()) {
        await image.scrollIntoViewIfNeeded();
        await expect
          .poll(() => image.evaluate((element: HTMLImageElement) => element.currentSrc))
          .toMatch(new RegExp(`-${colorScheme}(?:-(?:768|1536))?\\.webp$`));
      }
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
      await expect(page.getByRole("group", { name: "Explore OpenPost" })).toBeVisible();
      if (colorScheme === "dark") {
        await dismissTelemetryConsent(page);
        const enlarge = page.getByRole("link", { name: "Enlarge Compose screenshot" });
        const dialog = page.getByRole("dialog");
        await enlarge.click();
        const close = page.getByRole("button", { name: "Close Compose screenshot" });
        await expect(close).toBeInViewport();
        await close.click({ timeout: 5000 });
        await expect(dialog).toBeHidden();
        await expect(enlarge).toBeFocused();

        await enlarge.press("Enter");
        const image = dialog.getByRole("img");
        await expect(image).toBeVisible();
        await expect
          .poll(() => image.evaluate((img: HTMLImageElement) => img.currentSrc))
          .toMatch(/\/main-dark\.webp$/);
        // The viewer opens fitted to the screen, like a lightbox.
        expect(
          await image.evaluate((img) => img.getBoundingClientRect().width),
        ).toBeLessThanOrEqual(320);
        await dialog.getByRole("button", { name: "Zoom in" }).click();
        await image.hover();
        const { width, x } = await image.evaluate((img) => img.getBoundingClientRect().toJSON());
        expect(width).toBeGreaterThan(320);
        await page.mouse.wheel(160, 0);
        await expect
          .poll(() => image.evaluate((img) => img.getBoundingClientRect().x))
          .toBeLessThan(x);
        expect(await page.evaluate(() => window.scrollX)).toBe(0);
        await page.keyboard.press("Escape");
        await expect(dialog).toBeHidden();
        await expect(enlarge).toBeFocused();

        await enlarge.click();
        await dialog.getByRole("img").click();
        await expect(dialog).toBeHidden();
        await expect(enlarge).toBeFocused();
      }
      await expect
        .poll(() =>
          page
            .locator("img")
            .evaluateAll((images) =>
              images
                .filter((image) => image.loading !== "lazy")
                .every((image) => image.complete && image.naturalWidth > 0),
            ),
        )
        .toBe(true);
      if (process.env.OPENPOST_CAPTURE_LANDING === "1") {
        await page.evaluate(() => document.fonts.ready);
        for (const heading of ["channels-title", "versions-title", "voices-title"]) {
          await page.locator(`#${heading}`).scrollIntoViewIfNeeded();
        }
        await page.getByRole("heading", { level: 1 }).scrollIntoViewIfNeeded();
      }
    });
  }

  test("the header star count lands without moving the navigation", async ({ page }) => {
    let releaseCount!: () => void;
    const countRequested = new Promise<void>((resolve) => (releaseCount = resolve));
    await page.route("**/api/v1/github-stars", async (route) => {
      await countRequested;
      await route.fulfill({ json: { count: 1234 } });
    });
    // The page asks for the count once its scripts run, which a busy runner can delay by seconds.
    const starRequest = page.waitForRequest("**/api/v1/github-stars");
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/");
    await starRequest;
    const pill = page.getByTestId("github-star-pill");
    await expect(pill).toBeVisible();
    const navigation = page.getByRole("navigation", { name: "Primary navigation" });
    const before = await navigation.boundingBox();
    releaseCount();
    await expect(pill).toHaveAccessibleName("OpenPost on GitHub, 1,234 stars");
    expect((await navigation.boundingBox())?.x).toBe(before?.x);
  });

  test("landing content has no automated accessibility violations", async ({ page }) => {
    await page.goto("/");
    // Hero items fade in on a full page load; measure contrast once they are fully opaque.
    await expect
      .poll(() =>
        page.evaluate(() =>
          [...document.querySelectorAll(".enter")].every(
            (element) => getComputedStyle(element).opacity === "1",
          ),
        ),
      )
      .toBe(true);
    const results = await new AxeBuilder({ page })
      .include("main")
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(results.violations).toEqual([]);
  });
});

test.describe("brand contrast", () => {
  test("the first theme switch waits for hydration", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    let releaseScripts!: () => void;
    const scriptsReady = new Promise<void>((resolve) => {
      releaseScripts = resolve;
    });
    await page.route("**/*", async (route) => {
      if (route.request().resourceType() === "script") await scriptsReady;
      await route.continue();
    });
    try {
      await page.goto("/", { waitUntil: "commit" });
      const switchTheme = page.locator("header.marketing-nav").getByRole("button", {
        name: "Use dark theme",
        exact: true,
      });
      await expect(switchTheme).toBeVisible();
      await expect(switchTheme).toBeDisabled();
      const switching = switchTheme.click();
      releaseScripts();
      await switching;
      await expect(page.locator("html")).toHaveClass(/\bdark\b/);
    } finally {
      releaseScripts();
    }
  });
});
