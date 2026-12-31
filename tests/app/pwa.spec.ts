import { expect, test } from "@playwright/test";

// These tests need the real /sw.js, which the suite blocks by default.
test.use({ serviceWorkers: "allow" });

test("service worker updates wait for every open app window to close", async ({
  page,
  context,
}) => {
  // The app deletes the retired cache after it registers the worker. Each window must finish
  // that before the test seeds the cache, or a late delete removes the seeded entry.
  await context.addInitScript(() => {
    sessionStorage.removeItem("pwa-cleanup-complete");
    const remove = caches.delete.bind(caches);
    caches.delete = async (name) => {
      const removed = await remove(name);
      if (name === "openpost-pages-1") sessionStorage.setItem("pwa-cleanup-complete", "yes");
      return removed;
    };
  });
  await page.goto("/image-editor");
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await page.waitForFunction(() => sessionStorage.getItem("pwa-cleanup-complete") === "yes");
  const second = await context.newPage();
  await second.goto("/image-editor");
  await second.waitForFunction(() => sessionStorage.getItem("pwa-cleanup-complete") === "yes");
  const updateWorkerCreated = context.waitForEvent("serviceworker", (worker) =>
    worker.url().endsWith("/sw.js?update-test=1"),
  );
  await page.evaluate(async () => {
    await (await caches.open("openpost-pages-1")).put("/old-page", new Response("legacy"));
    await navigator.serviceWorker.register("/sw.js?update-test=1", { scope: "/" });
  });
  const updateWorker = await updateWorkerCreated;
  await expect
    .poll(() =>
      page.evaluate(
        async () => (await navigator.serviceWorker.getRegistration())?.waiting?.scriptURL,
      ),
    )
    .toContain("?update-test=1");
  expect(await page.evaluate(() => navigator.serviceWorker.controller?.scriptURL)).not.toContain(
    "?update-test=1",
  );
  expect(await page.evaluate(() => caches.has("openpost-pages-1"))).toBe(true);
  await page.close();
  expect(
    await second.evaluate(
      async () => (await navigator.serviceWorker.getRegistration())?.waiting?.scriptURL,
    ),
  ).toContain("?update-test=1");
  await second.close();
  // Closing a page and activating its waiting worker are separate browser tasks.
  // Observe activation without opening another client that could keep the old worker alive.
  await expect
    .poll(() =>
      updateWorker.evaluate(
        "({ url: self.registration.active?.scriptURL, state: self.registration.active?.state })",
      ),
    )
    .toEqual({ url: updateWorker.url(), state: "activated" });
  const reopened = await context.newPage();
  await reopened.goto("/manifest.webmanifest");
  await expect
    .poll(() => reopened.evaluate(() => navigator.serviceWorker.controller?.scriptURL))
    .toContain("?update-test=1");
  // The app deletes the retired cache when it registers the worker.
  await reopened.goto("/image-editor");
  await expect.poll(() => reopened.evaluate(() => caches.has("openpost-pages-1"))).toBe(false);
});

test("desktop PWA is discoverable and controls a direct editor visit", async ({
  playwright,
  launchOptions,
  headless,
  channel,
  baseURL,
}) => {
  // Installation requires a regular profile. Playwright owns and removes this temporary one.
  const context = await playwright.chromium.launchPersistentContext("", {
    ...launchOptions,
    headless,
    channel,
    baseURL,
  });
  try {
    const page = context.pages()[0];
    await page.goto("/image-editor/local_design_pwa_probe");
    await expect(page.locator('link[rel="manifest"]')).toHaveAttribute(
      "href",
      "/manifest.webmanifest",
    );
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const registration = await navigator.serviceWorker.getRegistration();
          return registration?.active?.scriptURL;
        }),
      )
      .toBe(`${new URL(page.url()).origin}/sw.js`);
    const manifest = await page.request.get("/manifest.webmanifest");
    const data = await manifest.json();
    expect(data.id).toBe("/");
    expect(data.icons).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ sizes: "192x192", type: "image/png" }),
        expect.objectContaining({ sizes: "512x512", type: "image/png" }),
      ]),
    );
    const session = await page.context().newCDPSession(page);
    await session.send("Page.enable");
    expect((await session.send("Page.getInstallabilityErrors")).installabilityErrors).toEqual([]);
  } finally {
    await context.close();
  }
});

test("unvisited app pages have an offline fallback and APIs stay out of caches", async ({
  page,
  context,
}) => {
  await page.goto("/image-editor");
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await page.goto("/image-editor?code=pwa-test&token=pwa-test");
  await page.goto("/api/v1/version");
  const cacheURLs = await page.evaluate(async () => {
    const requests = await Promise.all(
      (await caches.keys()).map(async (name) => (await caches.open(name)).keys()),
    );
    return requests.flat().map((request) => request.url);
  });
  expect(cacheURLs.some((url) => url.includes("/api/"))).toBe(false);
  expect(cacheURLs.some((url) => url.includes("pwa-test"))).toBe(false);
  expect(cacheURLs.some((url) => url.includes("/image-editor-models/"))).toBe(false);
  expect(cacheURLs.some((url) => url.includes("/offline.html"))).toBe(true);
  await context.setOffline(true);
  await page.goto("/quick-cut");
  await expect(page.getByRole("heading", { name: "You're offline" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Try again" })).toBeVisible();
});

test("the start page opens from its kept copy until a newer version exists", async ({ page }) => {
  // Notes which pages opened, and uses the page the moment it is there when a test asks for that.
  await page.addInitScript(() =>
    new MutationObserver((_, watch) => {
      if (!document.body) return;
      watch.disconnect();
      const opened = document.querySelector('meta[name="older-page"]') ? "older " : "current ";
      sessionStorage.setItem("opened", (sessionStorage.getItem("opened") ?? "") + opened);
      if (sessionStorage.getItem("use-page"))
        document.body.dispatchEvent(new Event("input", { bubbles: true }));
    }).observe(document, { childList: true, subtree: true }),
  );
  // A page that is starting over cannot answer.
  const opened = () =>
    page.evaluate(() => sessionStorage.getItem("opened")?.trim()).catch(() => undefined);
  await page.goto("/");
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await page.waitForLoadState("networkidle");
  // The page of an older release, as the last visit before an update leaves it.
  const keepOlderPage = (usePage: boolean) =>
    page.evaluate(async (usePage) => {
      sessionStorage.clear();
      if (usePage) sessionStorage.setItem("use-page", "yes");
      const current = await (await fetch("/", { cache: "no-store" })).text();
      const { version } = await (await fetch("/_app/version.json")).json();
      const older = current
        .replaceAll(version, "older")
        .replace("<head>", '<head><meta name="older-page">');
      const pages = await caches.open("openpost-pages-2");
      await pages.put("/", new Response(older, { headers: { "Content-Type": "text/html" } }));
    }, usePage);

  await keepOlderPage(false);
  await page.goto("/", { waitUntil: "commit" });
  await expect.poll(opened).toBe("older current");
  await page.waitForLoadState("networkidle");
  expect(await opened()).toBe("older current");

  // Someone already using the page keeps it, and the next visit opens the new version.
  await keepOlderPage(true);
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  expect(await opened()).toBe("older");
  await page.goto("/");
  await expect.poll(opened).toBe("older current");

  // A proxy that wants a new sign-in answers with its own page, so the kept one gives way, once.
  await page.evaluate(() => sessionStorage.clear());
  await page.route("**/_app/version.json", (route) =>
    route.fulfill({ status: 302, headers: { Location: "/proxy-sign-in" } }),
  );
  await page.goto("/", { waitUntil: "commit" });
  await expect.poll(opened).toBe("current current");
  await page.waitForLoadState("networkidle");
  expect(await opened()).toBe("current current");
});
