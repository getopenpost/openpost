import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { authenticatePage, createPublication, createWorkspace, registerUser } from "./helpers";

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

async function openPosts(page: Page, request: Parameters<typeof registerUser>[0]) {
  const { token } = await registerUser(request, `phone-back-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, token, "Phone studio");
  await authenticatePage(page, token);
  await page.goto(`/settings?workspace=${workspace.id}`);
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
  await page.goto(`/publications?workspace=${workspace.id}`);
  await expect(page.getByRole("button", { name: "More", exact: true })).toBeVisible();
  return { token, workspace };
}

const position = (page: Page) =>
  page.evaluate(
    () =>
      (window as unknown as { navigation: { currentEntry: { index: number } } }).navigation
        .currentEntry.index,
  );

/** Opening a layer adds its history entry a moment later. */
async function openMore(page: Page) {
  const before = await position(page);
  await page.getByRole("button", { name: "More", exact: true }).tap();
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  await expect.poll(() => position(page)).toBe(before + 1);
  return { menu, before };
}

test("Back closes the open sheet and stays on the page", async ({ page, request }) => {
  await openPosts(page, request);
  const url = page.url();
  const { menu, before } = await openMore(page);

  await page.goBack();
  await expect(menu).toHaveCount(0);
  expect(page.url()).toBe(url);
  expect(await position(page)).toBe(before);

  // The next Back is an ordinary one.
  await page.goBack();
  await expect(page).toHaveURL(/\/settings/);
});

test("a sheet closed by hand leaves no extra Back press behind", async ({ page, request }) => {
  await openPosts(page, request);
  const { menu, before } = await openMore(page);

  await page.touchscreen.tap(195, 60);
  await expect(menu).toHaveCount(0);
  await expect.poll(() => position(page)).toBe(before);
});

test("Back returns to the page after following a link in a sheet", async ({ page, request }) => {
  await openPosts(page, request);
  const { menu, before } = await openMore(page);

  await menu.getByRole("menuitem", { name: "Analytics", exact: true }).tap();
  await expect(page).toHaveURL(/\/analytics/);
  await page.goBack();
  await expect(page).toHaveURL(/\/publications/);
  await expect(page.getByRole("heading", { level: 1, name: "Posts" })).toBeVisible();
  await expect.poll(() => position(page)).toBe(before);

  await page.goForward();
  await expect(page).toHaveURL(/\/analytics/);
  await expect(page.getByRole("heading", { level: 1, name: "Analytics" })).toBeVisible();
});

test("reloading with a sheet open leaves no dead Back press", async ({ page, request }) => {
  await openPosts(page, request);
  const { before } = await openMore(page);

  await page.reload();
  await expect.poll(() => position(page)).toBe(before);
  await expect(page.getByRole("menu")).toHaveCount(0);
});

test("closing a sheet does not cancel a page load that follows it", async ({ page, request }) => {
  await openPosts(page, request);
  await openMore(page);
  // Slower than the history cleanup, like a provider sign-in or checkout page.
  await page.route("**/settings?leaving=1", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 500));
    await route.continue();
  });

  await page.evaluate(() => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    location.assign("/settings?leaving=1");
  });
  await expect(page).toHaveURL(/\/settings/);
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
});

test("the publish bar stays above the tabs, and a sideways phone keeps them", async ({
  page,
  request,
}) => {
  const { token, workspace } = await openPosts(page, request);
  const post = await createPublication(
    request,
    token,
    workspace.id,
    Array.from({ length: 40 }, (_, line) => `Line ${line}`).join("\n"),
  );
  await page.goto(`/publications/${post.id}?workspace=${workspace.id}`);
  const bar = page.getByTestId("mobile-composer-action-bar");
  const tabs = page.locator('[data-slot="mobile-bottom-nav"]');
  await expect(page.getByText("Line 39")).toBeAttached();
  for (const size of [
    { width: 390, height: 844 },
    { width: 844, height: 390 },
  ]) {
    await page.setViewportSize(size);
    await expect(bar).toBeVisible();
    await expect(tabs).toBeVisible();
    await expect
      .poll(async () => {
        const [action, navigation] = await Promise.all([bar.boundingBox(), tabs.boundingBox()]);
        return Math.round(action!.y + action!.height - navigation!.y);
      })
      .toBeLessThanOrEqual(1);
  }
});
