import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { authenticatePage, createWorkspace, registerUser } from "./helpers";

test.use({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });

async function openPosts(page: Page, request: Parameters<typeof registerUser>[0]) {
  const { token } = await registerUser(request, `mobile-more-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, token, "Phone studio");
  await authenticatePage(page, token);
  await page.goto(`/publications?workspace=${workspace.id}`);
  const more = page.getByRole("button", { name: "More", exact: true });
  await expect(more).toBeVisible();
  return more;
}

test("releasing the press that opens More keeps its main list, which leads to Links", async ({
  page,
  request,
}) => {
  const more = await openPosts(page, request);
  const box = (await more.boundingBox())!;
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const menu = page.getByRole("menu");

  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  // The sheet opens over its trigger, so the release lands on a row.
  await expect
    .poll(() =>
      page.evaluate(
        ({ x, y }) => Boolean(document.elementFromPoint(x, y)?.closest('[role="menuitem"]')),
        point,
      ),
    )
    .toBe(true);
  await page.mouse.up();

  await expect(menu.getByRole("menuitem", { name: "Profile", exact: true })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Back", exact: true })).toHaveCount(0);

  if (process.env.OPENPOST_CAPTURE_LINKS)
    await page.screenshot({ path: "tmp/links-ux-mockups/more-mobile.png", animations: "disabled" });
  await menu.getByRole("menuitem", { name: "Links", exact: true }).click();
  await expect(page).toHaveURL(/\/analytics\/links/);
  await expect(menu).toHaveCount(0);
});

test.describe("touch", () => {
  test.use({ hasTouch: true });

  test("a tap opens the More list and a second tap opens Profile", async ({ page, request }) => {
    const more = await openPosts(page, request);
    const menu = page.getByRole("menu");
    await more.tap();
    const profile = menu.getByRole("menuitem", { name: "Profile", exact: true });
    await expect(profile).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Back", exact: true })).toHaveCount(0);

    await profile.tap();
    await expect(menu.getByRole("menuitem", { name: "Back", exact: true })).toBeVisible();
  });
});
