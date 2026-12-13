import { expect, test, type APIRequestContext } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { authenticatePage, createWorkspace, password, registerUser } from "./helpers";

type Origin = "standalone" | "post";

async function createLinks(
  request: APIRequestContext,
  token: string,
  workspaceId: string,
  links: { title: string; destination: string; origin: Origin }[],
): Promise<{ id: string; short_url: string; title: string }[]> {
  const response = await request.post(`/api/v1/workspaces/${workspaceId}/links`, {
    headers: { Authorization: `Bearer ${token}` },
    data: { request_id: randomUUID(), links },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
  return (await response.json()).links;
}

test("the link library separates standalone and post links and keeps the view", async ({
  page,
  request,
}) => {
  const auth = await registerUser(request, `link-origin-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, auth.token, "Origin studio");
  const [newsletter, , post] = await createLinks(request, auth.token, workspace.id, [
    {
      title: "Newsletter signup",
      destination: "https://example.com/news",
      origin: "standalone",
    },
    {
      title: "Spring sale",
      destination: "https://example.com/sale",
      origin: "standalone",
    },
    {
      title: "Launch thread",
      destination: "https://example.com/launch",
      origin: "post",
    },
  ]);
  await authenticatePage(page, auth.token);
  await page.goto(`/analytics/links?workspace=${workspace.id}`);

  const library = page.getByTestId("link-library");
  const views = page.getByRole("group", { name: "Show links" });
  const chip = (name: string) => views.getByRole("button", { name, exact: true });
  await expect(page.getByRole("heading", { name: "Links", exact: true })).toBeVisible();
  await expect(chip("Standalone")).toHaveAttribute("aria-pressed", "true");
  await expect(library.getByRole("link", { name: /Newsletter signup/ })).toBeVisible();
  await expect(library.getByRole("link", { name: /Spring sale/ })).toBeVisible();
  await expect(library.getByRole("link", { name: /Launch thread/ })).toHaveCount(0);

  await chip("Post links").click();
  await expect(page).toHaveURL(/[?&]origin=post/);
  await expect(chip("Post links")).toHaveAttribute("aria-pressed", "true");
  await expect(library.getByRole("link", { name: /Launch thread/ })).toBeVisible();
  await expect(library.getByRole("link", { name: /Newsletter signup/ })).toHaveCount(0);

  // Export follows the view.
  const downloading = page.waitForEvent("download");
  await page.getByRole("button", { name: "More options" }).click();
  await page.getByRole("menuitem", { name: "Export CSV" }).click();
  const csv = await readFile(await (await downloading).path(), "utf8");
  expect(csv).toContain(post.short_url);
  expect(csv).not.toContain(newsletter.short_url);

  // Search is kept while switching views, and the view survives reload and back.
  await page.getByRole("searchbox", { name: "Search links" }).fill("sale");
  await expect(page).toHaveURL(/[?&]q=sale/);
  await expect(library).toContainText("No links match");
  await chip("All").click();
  await expect(page).toHaveURL(/origin=all/);
  await expect(page).toHaveURL(/q=sale/);
  await expect(library.getByRole("link", { name: /Spring sale/ })).toBeVisible();
  await page.reload();
  await expect(chip("All")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("searchbox", { name: "Search links" })).toHaveValue("sale");
  await library.getByRole("link", { name: /Spring sale/ }).click();
  await expect(page).toHaveURL(/\/analytics\/links\/[^/?]+/);
  await page.goBack();
  await expect(chip("All")).toHaveAttribute("aria-pressed", "true");
  await expect(library.getByRole("link", { name: /Spring sale/ })).toBeVisible();
  await page.getByRole("searchbox", { name: "Search links" }).fill("");
  await expect(library.getByRole("link")).toHaveCount(3);

  // A link made in the library is standalone, so creating one from Post links switches view.
  await chip("Post links").click();
  await expect(library.getByRole("link")).toHaveCount(1);
  await page.getByRole("button", { name: "New link", exact: true }).first().click();
  await page.locator("#link-destination").fill("https://example.com/event");
  await page.locator("#link-title").fill("Event page");
  await page.getByRole("button", { name: "Create link", exact: true }).click();
  await expect(chip("Standalone")).toHaveAttribute("aria-pressed", "true");
  await expect(page).not.toHaveURL(/origin=/);
  await expect(library.getByRole("link", { name: /Event page/ })).toBeVisible();
});

test("an empty view explains itself and phones copy from the row", async ({
  page,
  request,
  browserName,
}) => {
  const auth = await registerUser(request, `link-origin-empty-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, auth.token, "Post studio");
  const [post] = await createLinks(request, auth.token, workspace.id, [
    {
      title: "Launch thread",
      destination: "https://example.com/launch",
      origin: "post",
    },
  ]);
  if (browserName === "chromium")
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.setViewportSize({ width: 390, height: 844 });
  await authenticatePage(page, auth.token);
  await page.goto(`/analytics/links?workspace=${workspace.id}`);

  const library = page.getByTestId("link-library");
  const views = page.getByRole("group", { name: "Show links" });
  await expect(library).toContainText("No standalone links yet");
  await expect(page.getByText("No links yet", { exact: true })).toHaveCount(0);
  await views.getByRole("button", { name: "Post links", exact: true }).click();
  const row = library.getByRole("listitem").filter({ hasText: "Launch thread" });
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: "Copy" }).click();
  if (browserName === "chromium")
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(post.short_url);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  // A workspace without any links keeps the first-run guidance instead of the filter.
  const fresh = await createWorkspace(request, auth.token, "Fresh studio");
  await page.evaluate((workspace) => {
    localStorage.setItem("openpost_current_workspace", JSON.stringify(workspace));
  }, fresh);
  await page.goto("/analytics/links");
  await expect(page.getByRole("button", { name: "Switch workspace: Fresh studio" })).toBeVisible();
  await expect(page.getByText("No links yet", { exact: true })).toBeVisible();
  await expect(page.getByRole("group", { name: "Show links" })).toHaveCount(0);
});

test("browser Back restores the view and search chosen without a reload", async ({
  page,
  request,
}) => {
  const auth = await registerUser(request, `link-origin-back-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, auth.token, "Back studio");
  await createLinks(request, auth.token, workspace.id, [
    {
      title: "Founder bio",
      destination: "https://example.com/bio",
      origin: "standalone",
    },
    {
      title: "Summer launch",
      destination: "https://example.com/summer",
      origin: "post",
    },
    {
      title: "Summer recap",
      destination: "https://example.com/recap",
      origin: "post",
    },
  ]);
  await page.setViewportSize({ width: 390, height: 844 });
  await authenticatePage(page, auth.token);
  await page.goto(`/analytics/links?workspace=${workspace.id}`);

  const library = page.getByTestId("link-library");
  const chip = (name: string) =>
    page.getByRole("group", { name: "Show links" }).getByRole("button", { name, exact: true });
  const search = page.getByRole("searchbox", { name: "Search links" });
  await chip("Post links").click();
  await expect(library.getByRole("link", { name: /Summer recap/ })).toBeVisible();

  // Straight back from a link.
  await library.getByRole("link", { name: /Summer launch/ }).click();
  await expect(page).toHaveURL(/\/analytics\/links\/[^/?]+/);
  await page.goBack();
  await expect(page).toHaveURL(/origin=post/);
  await expect(chip("Post links")).toHaveAttribute("aria-pressed", "true");
  await expect(library.getByRole("link", { name: /Founder bio/ })).toHaveCount(0);

  // The page's own back link opens the default view; browser Back twice returns to the search.
  await search.fill("launch");
  await expect(page).toHaveURL(/q=launch/);
  await expect(library.getByRole("link", { name: /Summer recap/ })).toHaveCount(0);
  await library.getByRole("link", { name: /Summer launch/ }).click();
  await page.getByRole("link", { name: "Links", exact: true }).first().click();
  await expect(chip("Standalone")).toHaveAttribute("aria-pressed", "true");
  await page.goBack();
  await expect(page).toHaveURL(/\/analytics\/links\/[^/?]+/);
  await page.goBack();
  await expect(page).toHaveURL(/origin=post/);
  await expect(chip("Post links")).toHaveAttribute("aria-pressed", "true");
  await expect(search).toHaveValue("launch");
  await expect(library.getByRole("link", { name: /Summer launch/ })).toBeVisible();
  await expect(library.getByRole("link", { name: /Summer recap/ })).toHaveCount(0);
});

test("an interrupted pause needs an explicit retry after signing in", async ({ page, request }) => {
  const auth = await registerUser(request, `link-expiry-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, auth.token, "Studio");
  const [link] = await createLinks(request, auth.token, workspace.id, [
    { title: "Book a demo", origin: "standalone", destination: "https://studio.example.com/demo" },
  ]);
  await authenticatePage(page, auth.token);
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto("/analytics/links");
  const row = page
    .getByTestId("link-library")
    .getByRole("listitem")
    .filter({ hasText: "Book a demo" });
  const actions = row.getByRole("button", { name: /Actions for/ });
  await actions.click();
  const writes: number[] = [];
  page.on("response", (response) => {
    if (response.request().method() === "PATCH" && response.url().endsWith("/links/" + link.id))
      writes.push(response.status());
  });
  await page.context().clearCookies({ name: "openpost_session" });
  await page.getByRole("menuitem", { name: "Pause", exact: true }).click();
  const dialog = page.getByTestId("session-expired-dialog");
  await expect(dialog).toBeVisible();
  expect(writes).toEqual([401]);
  await dialog.locator("#session-expired-password").fill(password);
  await dialog.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(dialog).toBeHidden();
  const notice = page.locator("[data-sonner-toast]").filter({ hasText: "Link unchanged" });
  await expect(notice).toContainText(link.short_url.replace("https://", ""));
  expect(writes).toEqual([401]);
  if (process.env.OPENPOST_CAPTURE_LINKS)
    await page.screenshot({ path: "tmp/ux-review/expired-link-retry.png", animations: "disabled" });
  await notice.getByRole("button", { name: "Pause", exact: true }).click();
  await expect(row).toContainText("Paused");
  expect(writes).toEqual([401, 200]);
  await page.reload();
  await expect(row).toContainText("Paused");
  await page.setViewportSize({ width: 1280, height: 800 });
  await actions.press("Enter");
  await page.getByRole("menuitem", { name: "Resume", exact: true }).press("Enter");
  await expect(row).not.toContainText("Paused");
  await page.reload();
  await expect(row).toContainText("Book a demo");
  await expect(row).not.toContainText("Paused");
  expect(writes).toEqual([401, 200, 200]);
});
