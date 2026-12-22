import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { dismissTelemetryConsent } from "./helpers";

test.describe("landing page", () => {
  test("features and channel marks lead to their guides", async ({ page }) => {
    await page.goto("/");
    await dismissTelemetryConsent(page);
    const features = page.getByRole("region", { name: "Features", exact: true });
    for (const [name, href] of [
      ["See your whole week before Monday starts", "https://openpo.st/docs/guides/scheduling"],
      ["Answer people without opening the feed", "https://openpo.st/docs/guides/inbox"],
      ["Know what worked before you write the next one", "https://openpo.st/docs/guides/analytics"],
      ["Never forget to announce a release again", "https://openpo.st/docs/workflows"],
      ["Connect your assistant", "https://openpo.st/docs/mcp"],
      ["Schedule the launch post right after git push", "https://openpo.st/docs/automate"],
      ["Make the graphic without opening Canva", "/tools/social-media-image-editor"],
      ["Cut the awkward pauses and caption the rest", "/tools/social-media-video-editor"],
    ]) {
      // A feature link carries its heading and its sentence.
      const link = features.getByRole("link", { name });
      await link.focus();
      await expect(link).toBeFocused();
      await expect(link).toHaveAttribute("href", href);
    }
    await expect(
      page
        .getByRole("region", { name: "Before you get your card out" })
        .getByRole("link", { name: /Ask me on Discord/ }),
    ).toHaveAttribute("href", "https://discord.com/invite/u2QwukmY4W");
    await page
      .getByRole("region", { name: /networks without keeping/ })
      .getByRole("link", { name: "Instagram publishing guide" })
      .click();
    await expect(page).toHaveURL(/\/platforms\/instagram$/);
  });

  test("scrolling delivers the update to every network, and scrolling back rewinds it", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await dismissTelemetryConsent(page);
    const section = page.getByRole("region", { name: /^Write it once/ });
    const posts = section.getByRole("list").locator(".card");
    await expect(posts).toHaveCount(5);
    /** Scrolls to a share of the way through the section's own scroll distance. */
    const travel = (share: number) =>
      section.evaluate((node, share) => {
        const track = node.querySelector(".track")!.getBoundingClientRect();
        const top = scrollY + track.top;
        scrollTo({ top: top + (track.height - innerHeight) * share, behavior: "instant" });
      }, share);
    const shown = () =>
      posts.evaluateAll((cards) => cards.map((card) => getComputedStyle(card).opacity));
    await travel(0);
    await expect.poll(shown).toEqual(["0", "0", "0", "0", "0"]);
    await travel(1);
    await expect.poll(shown).toEqual(["1", "1", "1", "1", "1"]);
    for (const post of await posts.all()) await expect(post).toBeInViewport({ ratio: 0.95 });
    await travel(0);
    await expect.poll(shown).toEqual(["0", "0", "0", "0", "0"]);
  });

  test("every update version is on the page with reduced motion", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/");
    const section = page.getByRole("region", { name: /^Write it once/ });
    const posts = section.getByRole("list").locator(".card");
    await section.scrollIntoViewIfNeeded();
    expect(
      await posts.evaluateAll((cards) => cards.map((card) => getComputedStyle(card).opacity)),
    ).toEqual(["1", "1", "1", "1", "1"]);
    // Nothing is held in place, so the section is about one screen high.
    expect((await section.boundingBox())!.height).toBeLessThan(1300);
  });

  test("the sample workflow waits for an approval before anything goes out", async ({ page }) => {
    await page.goto("/");
    await dismissTelemetryConsent(page);
    const features = page.getByRole("region", { name: "Features", exact: true });
    const approve = features.getByRole("button", { name: /^Approve/ });
    await approve.scrollIntoViewIfNeeded();
    // The run reaches the approval by itself, then waits for an answer.
    await expect(approve).toBeEnabled({ timeout: 10_000 });
    await expect(approve).toHaveText(/^\s*Approve\s/);
    await approve.click();
    await expect(approve).toHaveText(/^\s*Approved\s/, { timeout: 1000 });
  });

  test("picking a prompt opens that chat and answers it", async ({ page }) => {
    await page.goto("/");
    await dismissTelemetryConsent(page);
    const section = page.getByRole("region", { name: "Tell Claude or ChatGPT what to post" });
    const chat = section.getByRole("group", { name: /^Chat with/ });
    const prompt = section.getByRole("button", { name: "What’s empty next week?" });
    await chat.scrollIntoViewIfNeeded();
    await expect(chat).toHaveAttribute("data-live");
    await prompt.click();
    await expect(prompt).toHaveAttribute("aria-pressed", "true");
    const answer = chat.getByText("Tuesday and Thursday were empty.");
    await expect(chat).toHaveAccessibleName("Chat with Claude");
    // The prompt is typed and worked on first, then the answer comes.
    await expect(answer).toHaveCSS("opacity", "0");
    await expect(answer).toHaveCSS("opacity", "1", { timeout: 15_000 });
    // A picked chat stays open, and picking another one can interrupt it.
    await section.getByRole("button", { name: "Which post did best last month?" }).click();
    await expect(chat).toHaveAccessibleName("Chat with ChatGPT");
    await expect(answer).toHaveCount(0);
  });

  test("the sample video plays, pauses and stays where it was dragged", async ({ page }) => {
    await page.goto("/");
    await dismissTelemetryConsent(page);
    const features = page.getByRole("region", { name: "Features", exact: true });
    const playhead = features.getByRole("slider", { name: "Scrub the sample video" });
    const seconds = async () => Number(await playhead.getAttribute("aria-valuenow"));
    await playhead.scrollIntoViewIfNeeded();
    await features.getByRole("button", { name: "Pause sample" }).click();
    await playhead.press("Home");
    await features.getByRole("button", { name: "Play sample" }).click();
    await expect.poll(seconds).toBeGreaterThan(0.5);
    await features.getByRole("button", { name: "Pause sample" }).click();
    const paused = await seconds();
    await page.waitForTimeout(300);
    expect(await seconds()).toBe(paused);
  });

  test("the sample editors can be used with the keyboard", async ({ page }) => {
    await page.goto("/");
    await dismissTelemetryConsent(page);
    const features = page.getByRole("region", { name: "Features", exact: true });
    const playhead = features.getByRole("slider", { name: "Scrub the sample video" });
    await playhead.scrollIntoViewIfNeeded();
    await features.getByRole("button", { name: "Pause sample" }).click();
    const caption = features.locator(".caption");
    const seek = async (key: string, presses: number) => {
      for (let press = 0; press < presses; press++) await playhead.press(key);
    };
    await playhead.press("Home");
    await expect(caption).toHaveText("");
    await seek("ArrowRight", 20);
    await expect(caption).toHaveText(/Twelve new cups/);
    await seek("ArrowLeft", 20);
    await expect(caption).toHaveText("");

    const title = features.getByRole("button", { name: /^Move the sample title/ });
    const across = () => title.evaluate((node) => parseFloat(node.style.left));
    await title.press("ArrowLeft");
    const before = await across();
    await title.press("ArrowLeft");
    expect(await across()).toBeLessThan(before);
    const printed = () =>
      features.locator(".art canvas").evaluate((canvas: HTMLCanvasElement) => {
        const { data } = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height);
        let inked = 0;
        for (let at = 3; at < data.length; at += 4) if (data[at]) inked += 1;
        return inked / (data.length / 4);
      });
    await features.getByRole("button", { name: "Original", exact: true }).click();
    await expect.poll(printed).toBe(0);
    await features.getByRole("button", { name: "Dither", exact: true }).click();
    await expect.poll(printed).toBe(1);
  });

  test("every quote is on the wall, and phones can open the rest", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/");
    await dismissTelemetryConsent(page);
    const quotes = page.getByRole("region", { name: "From people who had other things to do" });
    const sources = quotes.getByRole("link", { name: /quote by/ });
    for (const author of [
      "Risa",
      "Marius Bogdan Lixandru",
      "Rob Ramos",
      "Alejandro",
      "u/Gloomy-Recover-9702",
      "u/GreenSundance",
      "u/sam_sng",
      "gazuga",
      "Houssam",
      "u/Kiruto091",
    ]) {
      await expect(quotes.getByRole("link", { name: `quote by ${author}` })).toHaveCount(1);
    }
    const all = await sources.count();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(sources).toHaveCount(5);
    await quotes.getByText(/^Show \d+ more quotes$/).click();
    await expect(sources).toHaveCount(all);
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
    await page.locator("summary").filter({ hasText: "Can I cancel before I’m charged?" }).click();
    await expect(
      page.getByRole("region", { name: "Before you get your card out" }).locator("details[open]"),
    ).toContainText("You pay nothing today");
    await context.close();
  });

  for (const [saved, system] of [
    ["light", "dark"],
    ["dark", "light"],
  ] as const) {
    test(`first paint uses the saved ${saved} theme on a ${system} system`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: system });
      await page.addInitScript((mode) => localStorage.setItem("mode-watcher-mode", mode), saved);
      // Without the app's modules the page stays as it is first painted.
      let blocked = 0;
      await page.route(/\/_app\/.*\.js/, (route) => {
        blocked += 1;
        return route.abort();
      });
      await page.goto("/");
      expect(blocked).toBeGreaterThan(0);
      const drawn = (selector: string) =>
        page
          .locator(selector)
          .first()
          .evaluate((image: HTMLImageElement) => image.currentSrc);
      await expect
        .poll(() => drawn(".landscape img"))
        .toContain(saved === "dark" ? "coast-evening" : "coast-morning");
      await expect.poll(() => drawn("a.screenshot-link img")).toContain(`-${saved}`);
      await expect
        .poll(() => drawn("header.marketing-nav img"))
        .toMatch(saved === "dark" ? /logo-dark\.svg$/ : /logo\.svg$/);
    });
  }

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

    // The star trails state the same count, plus the visitor's own while they consider it.
    const sky = page.getByRole("region", { name: /^Open source/ });
    await expect(sky.getByText("1,234", { exact: true })).toBeVisible();
    await dismissTelemetryConsent(page);
    await sky.getByRole("link", { name: "Star on GitHub" }).hover();
    await expect(sky.getByText("1,235", { exact: true })).toBeVisible();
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
