import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { authenticatePage, createWorkspace, registerUser } from "./helpers";

const editor = (page: Page) => page.getByRole("textbox", { name: "Post text", exact: true });

/** The first visit of someone who never touched the setting: OpenPost opens on a new post. */
async function firstVisit(page: Page, request: APIRequestContext) {
  const { token } = await registerUser(request, `start-page-${randomUUID()}@example.com`);
  await createWorkspace(request, token, "Start page");
  await authenticatePage(page, token);
  await page.goto("/");
  await expect(editor(page)).toBeFocused();
}

async function chooseToday(page: Page) {
  await page.goto("/settings?tab=preferences");
  await page.locator("#preferences-landing").click();
  await page.getByRole("option", { name: "Today", exact: true }).click();
  await expect(page.locator("#preferences-landing")).toHaveText("Today");
}

async function opensOnToday(page: Page) {
  await expect(page).toHaveURL(/\/today$/);
  await expect(page.getByTestId("today-page")).toBeVisible();
}

test("a tab that opened on the composer follows a new start page", async ({ page, request }) => {
  await firstVisit(page, request);
  const settings = await page.context().newPage();
  await chooseToday(settings);

  await page.reload();
  await opensOnToday(page);

  // The tab that changed the setting had been on the composer too.
  await settings.goto("/");
  await opensOnToday(settings);
});

test("a new post stays through a refresh, and opening the app starts on Today again", async ({
  page,
  request,
}) => {
  await firstVisit(page, request);
  await chooseToday(page);
  await page.goto("/");
  await opensOnToday(page);

  await page.getByTestId("sidebar-new-post").click();
  await expect(editor(page)).toBeFocused();
  await page.reload();
  await expect(editor(page)).toBeFocused();
  await expect(page).toHaveURL(/\/$/);

  await page.goto("/");
  await opensOnToday(page);

  await page.getByTestId("sidebar-new-post").click();
  await expect(editor(page)).toBeFocused();
  await page.goto("/media");
  await page.goto("/");
  await opensOnToday(page);
});

test("every New post opens the composer when the app starts on Today", async ({
  page,
  request,
}) => {
  await firstVisit(page, request);
  await chooseToday(page);

  const [tab] = await Promise.all([
    page.context().waitForEvent("page"),
    page.getByTestId("sidebar-new-post").click({ modifiers: ["ControlOrMeta"] }),
  ]);
  await expect(editor(tab)).toBeVisible();
  await tab.close();
  // The tab it was opened from asked for nothing.
  await page.goto("/");
  await opensOnToday(page);

  await page.goto("/no-such-page");
  await page.getByRole("link", { name: "New post" }).click();
  await expect(editor(page)).toBeFocused();
});
