import { marketingGuides, type MarketingGuide } from "@openpost/social-images";
import { expect, test, type Page } from "@playwright/test";
import { dismissTelemetryConsent } from "./helpers";

test.describe("marketing guides", () => {
  const comparisons = marketingGuides.filter((guide) => guide.comparison);
  const images = comparisons.filter((guide) => guide.comparison?.category === "Images");
  // Pages about two networks are listed by the cross-posting guide.
  const pairs = marketingGuides.filter((guide) => guide.pair);
  const listed = marketingGuides.filter((guide) => !guide.pair);
  const content = listed.filter((guide) => !guide.comparison);

  function categoryFilters(page: Page, guides: MarketingGuide[]) {
    const group = page.getByRole("group", { name: "Filter resources by category" });
    const categories = new Set(
      guides.map((guide) => guide.comparison?.category ?? "Content guides"),
    );
    return ["All", ...categories].map((name) => group.getByRole("button", { name, exact: true }));
  }

  function guideLink(page: Page, guide: MarketingGuide) {
    const name = guide.comparison?.name ?? guide.question;
    return page
      .getByRole("main")
      .getByRole("link")
      .filter({ has: page.getByRole("heading", { name }) });
  }

  async function expectResources(page: Page, guides: MarketingGuide[]) {
    const main = page.getByRole("main");
    await expect(main.getByRole("status")).toHaveText(
      `${guides.length} ${guides.length === 1 ? "resource" : "resources"}`,
    );
    await expect(main.getByRole("link").filter({ has: page.getByRole("heading") })).toHaveCount(
      guides.length,
    );
    for (const guide of guides) {
      await expect(guideLink(page, guide)).toHaveAttribute("href", `/guides/${guide.slug}`);
    }
  }

  test.describe("buying guides without JavaScript", () => {
    test.use({ javaScriptEnabled: false });

    test("readers can discover every guide", async ({ page, request }) => {
      await page.goto("/guides");
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(
        page.getByRole("searchbox", { name: "Search guides and comparisons" }),
      ).toBeDisabled();
      for (const filter of categoryFilters(page, listed)) {
        await expect(filter).toBeDisabled();
      }
      await expectResources(page, listed);
      await guideLink(page, listed[0]).click();
      await expect(page).toHaveURL(`/guides/${listed[0].slug}`);
      const sitemap = await (await request.get("/sitemap.xml")).text();
      for (const { slug } of marketingGuides) {
        expect(sitemap).toContain(`https://openpo.st/guides/${slug}`);
      }
      await page.goto("/guides/cross-post-automatically");
      for (const { slug, pair } of pairs) {
        await expect(
          page
            .getByRole("main")
            .getByRole("link", { name: `${pair?.fromName} to ${pair?.toName}`, exact: true }),
        ).toHaveAttribute("href", `/guides/${slug}`);
      }
    });

    // A fixed number of pages a test, so a longer catalogue never runs out of time.
    const perTest = 10;
    for (let first = 0; first < marketingGuides.length; first += perTest) {
      const part = marketingGuides.slice(first, first + perTest);
      test(`readers can read the sourced answers from ${part[0].slug} on`, async ({
        page,
        request,
      }) => {
        for (const guide of part) {
          const path = `/guides/${guide.slug}`;
          await page.goto(path, { waitUntil: "domcontentloaded" });
          await expect(page.getByRole("heading", { level: 1 })).toHaveText(guide.question);
          expect(await page.title()).toContain("OpenPost");
          if (guide.comparison?.toolHref) {
            await expect(
              page.getByRole("heading", {
                name: "Both editors are free in your browser, with no account or watermark",
              }),
            ).toBeVisible();
            await expect(page.getByRole("table", { name: "OpenPost Hosted plans" })).toHaveCount(0);
          } else {
            await expect(
              page.getByRole("complementary", { name: "OpenPost Hosted readiness" }),
            ).toContainText("Check network requirements and live-account readiness");
          }
          await expect(page.getByRole("heading", { name: "Sources", exact: true })).toBeVisible();
          await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
            "href",
            `https://openpo.st${path}`,
          );
          await expect(
            page.locator(
              `link[rel="alternate"][type="text/markdown"][href="https://openpo.st${path}.md"]`,
            ),
          ).toHaveCount(1);
          const markdown = await request.get(`${path}.md`);
          expect(markdown.ok()).toBe(true);
          expect(await markdown.text()).toContain(guide.question);
        }
      });
    }
  });

  test("readers can filter comparisons, recover an empty search, and open a free editor", async ({
    page,
  }) => {
    await page.goto("/comparisons");
    await dismissTelemetryConsent(page);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    const filters = page.getByRole("group", { name: "Filter resources by category" });
    for (const control of categoryFilters(page, comparisons)) {
      expect((await control.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    }
    await filters.getByRole("button", { name: "Images", exact: true }).click();
    await expectResources(page, images);
    const search = page.getByRole("searchbox", { name: "Search guides and comparisons" });
    await search.fill("no matching tool");
    await expectResources(page, []);
    await expect(
      page.getByRole("heading", { name: "No resources match that search." }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Show all resources" }).click();
    await expect(search).toHaveValue("");
    await expect(filters.getByRole("button", { name: "All", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expectResources(page, comparisons);

    const imageGuide = images.find((guide) => guide.comparison?.toolHref);
    if (!imageGuide?.comparison?.toolHref || !imageGuide.comparison.toolLabel) {
      throw new Error("Expected an image comparison with a free editor link");
    }
    await guideLink(page, imageGuide).press("Enter");
    await expect(page).toHaveURL(`/guides/${imageGuide.slug}`);
    const tools = page.getByRole("complementary", { name: "Reading tools" });
    const editor = tools.getByRole("link", { name: imageGuide.comparison.toolLabel });
    await expect(editor).toBeVisible();
    for (const link of await tools.getByRole("link").all()) {
      expect((await link.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    }
    await editor.click();
    await expect(page).toHaveURL(imageGuide.comparison.toolHref);
    await page.goto("/guides");
    await filters.getByRole("button", { name: "Content guides", exact: true }).click();
    await expectResources(page, content);
  });
});

test.describe("extensions", () => {
  test("old extension links redirect to Feed Limiter", async ({ request }) => {
    for (const [oldPath, destination] of [
      ["/tools/x-timeline-blocker", "/tools/feed-limiter"],
      ["/tools/x-timeline-blocker/", "/tools/feed-limiter"],
      ["/tools/x-timeline-blocker.md", "/tools/feed-limiter.md"],
    ]) {
      const response = await request.get(`${oldPath}?source=old-link`, {
        maxRedirects: 0,
      });
      expect(response.status()).toBe(301);
      const location = new URL(response.headers().location, response.url());
      expect(location.pathname).toBe(destination);
      expect(location.searchParams.get("source")).toBe("old-link");
    }
  });
});
