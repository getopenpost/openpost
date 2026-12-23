import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { authenticatePage, createWorkspace, registerUser } from "./helpers";

// Slow and withheld downloads must reach the routes below, not a service worker.
test.use({ serviceWorkers: "block" });

const editor = (page: Page) => page.getByRole("textbox", { name: "Post text", exact: true });
const startField = (page: Page) => page.locator("#openpost-start-writing");

async function openOnce(page: Page, token: string) {
  await authenticatePage(page, token);
  await page.goto("/");
  await expect(editor(page)).toBeFocused();
}

test("words typed while the app is still loading are all in the post", async ({
  page,
  request,
}) => {
  const auth = await registerUser(request, `start-typing-${randomUUID()}@example.com`);
  await createWorkspace(request, auth.token, "Quick thoughts");
  await openOnce(page, auth.token);

  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/_app/**/*.js", async (route) => {
    await held;
    await route.continue();
  });
  await page.goto("/", { waitUntil: "commit" });
  await expect(startField(page)).toBeFocused();
  await page.keyboard.type("We shipped it todaz");
  await page.keyboard.press("Backspace");
  await page.keyboard.type("y.");
  await page.keyboard.press("Enter");
  expect(
    await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage })),
  ).not.toContain("We shipped it");

  release();
  // The app takes over somewhere between these keys.
  await page.keyboard.type("Faster than the coffee machine", { delay: 60 });
  await expect(startField(page)).toHaveCount(0);
  await expect(editor(page)).toBeFocused();
  await page.keyboard.type("!");
  await expect
    .poll(() => editor(page).evaluate((node) => (node as HTMLElement).innerText.trim()))
    .toBe("We shipped it today.\nFaster than the coffee machine!");
});

test("a start on another page never offers a place to type", async ({ page, request }) => {
  const auth = await registerUser(request, `start-today-${randomUUID()}@example.com`);
  await createWorkspace(request, auth.token, "Day first");
  await openOnce(page, auth.token);

  await page.evaluate(() => {
    localStorage.setItem("openpost-landing", "today");
    sessionStorage.clear();
  });
  await page.goto("/", { waitUntil: "commit" });
  await expect(page).toHaveURL(/\/today$/);
  await expect(startField(page)).toHaveCount(0);

  // A session that ended leaves the words nowhere to go, so the box goes too.
  await page.evaluate(() => localStorage.removeItem("openpost-landing"));
  await page.context().clearCookies();
  await page.goto("/");
  await expect(page.getByRole("link", { name: "Sign in" })).toBeVisible();
  await expect(startField(page)).toHaveCount(0);
});
