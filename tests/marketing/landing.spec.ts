import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { dismissTelemetryConsent } from "./helpers";

test.describe("landing page", () => {
  test("visitors can discover publishing, AI, memes, conversations, and developer tools", async ({
    page,
  }) => {
    await page.goto("/");
    await dismissTelemetryConsent(page);
    const features = page.getByRole("region", { name: "Everything around the post." });
    for (const name of [
      "Plan your publishing",
      "See inbox support",
      "Explore analytics",
      "Build your first workflow",
      "Connect your tools",
      "Media library",
      "Meme maker",
      "Auto repost",
      "AI writing",
      "Find people",
      "Teams and roles",
    ]) {
      const link = features.getByRole("link", { name, exact: true });
      await link.scrollIntoViewIfNeeded();
      await link.focus();
      await expect(link).toBeFocused();
      await expect(link).toHaveAttribute("href", /^https:\/\/openpo\.st\/docs(?:\/|$)/);
    }
    await expect(
      features.getByRole("link", { name: "Connect your tools", exact: true }),
    ).toHaveAttribute("href", "https://openpo.st/docs/automate");
    for (const [name, href] of [
      ["Image Editor", "/tools/social-media-image-editor"],
      ["Video Editor", "/tools/social-media-video-editor"],
    ]) {
      await expect(features.getByRole("link", { name, exact: true })).toHaveAttribute("href", href);
    }
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  });

  test("throwing a channel tile stays on the page and clicking one opens its guide", async ({
    page,
  }) => {
    await page.goto("/");
    await dismissTelemetryConsent(page);
    const channels = page.getByRole("region", { name: /channels\. One place to post\./ });
    await channels.scrollIntoViewIfNeeded();
    const tile = channels.getByRole("link", { name: "Instagram publishing guide" });
    // The tiles fall in turn, then settle.
    await expect(tile).toHaveCSS("opacity", "1");
    let last = await tile.boundingBox();
    await expect
      .poll(async () => {
        const box = await tile.boundingBox();
        const moved = Math.hypot(box!.x - last!.x, box!.y - last!.y);
        last = box;
        return moved;
      })
      .toBeLessThan(0.5);
    const from = { x: last!.x + last!.width / 2, y: last!.y + last!.height / 2 };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 60, from.y - 160, { steps: 8 });
    const held = await tile.boundingBox();
    expect(held!.y).toBeLessThan(last!.y - 80);
    await page.mouse.up();
    await expect(page).toHaveURL(/\/$/);

    await tile.focus();
    await tile.press("Enter");
    await expect(page).toHaveURL(/\/platforms\/instagram$/);
  });

  test("moving quotes can be paused", async ({ page }) => {
    await page.goto("/");
    await dismissTelemetryConsent(page);
    const quotes = page.getByRole("region", { name: "What people say." });
    await quotes.scrollIntoViewIfNeeded();
    const running = () =>
      quotes.evaluate(
        (section) =>
          section
            .getAnimations({ subtree: true })
            .filter((animation) => animation.playState === "running").length,
      );
    // Hovering a lane pauses it, so keep the pointer away from both.
    await page.mouse.move(0, 0);
    await expect.poll(running).toBe(2);
    const pause = quotes.getByRole("button", { name: "Pause moving quotes" });
    await pause.click();
    await expect(pause).toHaveAttribute("aria-pressed", "true");
    await page.mouse.move(0, 0);
    await expect.poll(running).toBe(0);
  });

  test("landing keeps trial terms and its tour accessible without JavaScript", async ({
    browser,
  }) => {
    const context = await browser.newContext({ javaScriptEnabled: false });
    const page = await context.newPage();
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toContainText("You build it.");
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
      page.getByRole("region", { name: "A few questions." }).locator("details[open]"),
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
        .locator('main img[src^="/assets/screenshots/"]')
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
        for (const heading of ["features-title", "channels-title", "voices-title"]) {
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

    // The galaxy draws one dot per star, so it states the same count, plus the visitor's own.
    const galaxy = page.getByRole("region", { name: "Open source. Yours to run." });
    await galaxy.getByRole("link", { name: "Star on GitHub" }).hover();
    await expect(galaxy.getByText("1,234 GitHub stars, drawn as a galaxy.")).toBeAttached();
    await expect(galaxy.getByText("1,235", { exact: true })).toBeVisible();
  });

  test("choosing an effect repaints the photo", async ({ page }) => {
    await page.goto("/");
    await dismissTelemetryConsent(page);
    const effects = page.getByRole("group", { name: "Effect" });
    await effects.scrollIntoViewIfNeeded();
    const canvas = page.getByRole("article", { name: "Make the picture, too." }).locator("canvas");
    const painted = () => canvas.evaluate((node: HTMLCanvasElement) => node.toDataURL().length);
    // An unpainted canvas is a few hundred bytes.
    await expect.poll(painted).toBeGreaterThan(10_000);
    const first = await painted();
    await effects.getByRole("button", { name: "Scanlines" }).click();
    await expect(effects.getByRole("button", { name: "Scanlines" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(await painted()).not.toBe(first);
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
