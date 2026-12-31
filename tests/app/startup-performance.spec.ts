import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { authenticatePage, createWorkspace, registerUser } from "./helpers";

// Cold downloads and network failures must reach the network, not a service worker.
test.use({ serviceWorkers: "block" });

// Chrome keeps 250 entries unless asked, so a page with more files would measure too low.
test.beforeEach(({ page }) =>
  page.addInitScript(() => performance.setResourceTimingBufferSize(5000)),
);

async function downloadedScriptBytes(page: Page): Promise<number> {
  return page.evaluate(() =>
    performance
      .getEntriesByType("resource")
      .filter(
        (entry): entry is PerformanceResourceTiming => entry instanceof PerformanceResourceTiming,
      )
      .filter((entry) => new URL(entry.name).pathname.endsWith(".js"))
      .reduce((total, entry) => total + entry.decodedBodySize, 0),
  );
}

test("Appearance does not download every settings panel", async ({ page, request }) => {
  const { token } = await registerUser(request, `settings-budget-${randomUUID()}@example.com`);
  await createWorkspace(request, token, "Settings performance");
  await authenticatePage(page, token);
  await page.goto("/settings?tab=appearance");
  await expect(page.locator("[data-theme-library-card]").first()).toBeVisible();
  await page.waitForLoadState("networkidle");
  const scriptBytes = await downloadedScriptBytes(page);
  expect(scriptBytes).toBeGreaterThan(0);
  expect(scriptBytes).toBeLessThan(3_000_000);
});

test("the composer downloads only the messages it can show", async ({ page, request }) => {
  const { token } = await registerUser(request, `composer-budget-${randomUUID()}@example.com`);
  await createWorkspace(request, token, "Composer performance");
  await authenticatePage(page, token);
  await page.goto("/");
  await expect(page.getByTestId("compose-shell").first()).toBeVisible();
  await page.waitForLoadState("networkidle");
  const scriptBytes = await downloadedScriptBytes(page);
  // Looking a message up in `m` by key adds every message in every language, about 6 MB.
  expect(scriptBytes).toBeGreaterThan(0);
  expect(scriptBytes).toBeLessThan(5_000_000);
});

test("a start downloads each of its files once", async ({ page, request }) => {
  const { token } = await registerUser(request, `composer-files-${randomUUID()}@example.com`);
  await createWorkspace(request, token, "Composer files");
  await authenticatePage(page, token);
  await page.goto("/");
  await expect(page.getByTestId("compose-shell").first()).toBeVisible();
  await page.waitForLoadState("networkidle");
  await (await page.context().newCDPSession(page)).send("Network.clearBrowserCache");

  const files: string[] = [];
  page.on("request", (file) => {
    if (file.url().includes("/_app/immutable/")) files.push(new URL(file.url()).pathname);
  });
  await page.reload();
  await expect(page.getByTestId("compose-shell").first()).toBeVisible();
  await page.waitForLoadState("networkidle");
  expect(files.filter((file) => file.endsWith(".css")).length).toBeGreaterThan(5);
  expect(files.filter((file, index) => files.indexOf(file) !== index)).toEqual([]);
});

test("login stays within its JavaScript budget with analytics disabled", async ({ page }) => {
  await page.goto("/login");
  await expect(page.getByRole("textbox", { name: "Email", exact: true })).toBeVisible();
  await page.waitForLoadState("networkidle");
  const scriptBytes = await downloadedScriptBytes(page);
  // Decoded bytes make the budget independent of server compression settings.
  // Production message modules carry every locale's text, so finishing a
  // translation pass grows this page even though only one locale renders.
  // The theme color validator loads only for custom themes; pulling it back
  // into startup adds about 190 KB and fails this budget.
  expect(scriptBytes).toBeGreaterThan(0);
  expect(scriptBytes).toBeLessThan(1_150_000);
});

test("a failed settings download leaves navigation usable and can recover", async ({
  page,
  request,
}) => {
  const { token } = await registerUser(request, `settings-recovery-${randomUUID()}@example.com`);
  await createWorkspace(request, token, "Settings recovery");
  await authenticatePage(page, token);
  await page.goto("/settings?tab=profile");
  await expect(page.locator('[data-slot="page-content"]').first()).toHaveAttribute(
    "aria-busy",
    "false",
  );
  await page.waitForLoadState("networkidle");
  let dropped = true;
  await page.route("**/*.js", (route) => (dropped ? route.abort("failed") : route.continue()));
  await page.locator('[data-settings-tab="security"]').click();
  await expect(page.getByText("Could not load settings. Refresh to try again.")).toBeVisible();
  await expect(page.getByTestId("settings-navigation")).toBeVisible();
  await page.locator('[data-settings-tab="profile"]').click();
  await expect(page.locator('[data-slot="page-content"]').first()).toHaveAttribute(
    "aria-busy",
    "false",
  );
  await expect(page.getByText("Could not load settings. Refresh to try again.")).toHaveCount(0);
  await page.locator('[data-settings-tab="security"]').click();
  await expect(page.getByText("Could not load settings. Refresh to try again.")).toBeVisible();
  dropped = false;
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(page).toHaveURL(/tab=security/);
  await expect(page.locator('[data-slot="page-content"]').first()).toHaveAttribute(
    "aria-busy",
    "false",
  );
  await expect(page.getByText("Could not load settings. Refresh to try again.")).toHaveCount(0);
});
