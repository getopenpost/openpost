import { randomUUID } from "node:crypto";
import { expect, type APIRequestContext, type Page } from "@playwright/test";
import { studio, studioAccount, type RecordScene } from "./studio-fixture";

export async function mentionDemo(page: Page, request: APIRequestContext, record: RecordScene) {
  const { workspaceId } = await studio(page, request, "lily@studio.example");
  studioAccount(workspaceId, "x");
  await page.goto("/");
  await page.getByRole("button", { name: "Toggle sidebar", exact: true }).press("Enter");
  const editor = page.getByRole("textbox", { name: "Post text", exact: true });
  await editor.fill("Our new prints were illustrated by");
  await editor.press("End");
  await expect(page.getByTestId("composer-primary-delivery-action")).toBeEnabled();
  await page.waitForTimeout(500);
  await record(page, async () => {
    await editor.pressSequentially(" @maya", { delay: 120 });
    const add = page.getByRole("option", { name: "Add mention", exact: true });
    await add.hover();
    await page.waitForTimeout(750);
    await add.click();
    const dialog = page.getByRole("dialog", { name: "Saved mentions" });
    await expect(dialog.getByLabel("Mention shortcut")).toHaveValue("@maya");
    await page.waitForTimeout(650);
    await dialog.getByLabel("X", { exact: true }).pressSequentially("@mayaprints", { delay: 80 });
    const save = dialog.getByRole("button", { name: "Save and insert" });
    await save.hover();
    await page.waitForTimeout(600);
    await save.click();
    await expect(editor.locator("[data-mention]")).toHaveText("@maya");
  });
}

export async function exportDemo(page: Page, request: APIRequestContext, record: RecordScene) {
  await studio(page, request, "ruby@studio.example");
  const accounts = [
    { platform: "instagram", username: "acornprints" },
    { platform: "bluesky", username: "acornprints.bsky.social" },
    { platform: "linkedin", username: "Acorn Studio" },
  ].map((account) => ({
    ...account,
    id: randomUUID(),
    status: "ok",
    account_supported: true,
    content_supported: true,
    metrics: {},
    follower_series: [],
    last_synced_at: new Date().toISOString(),
  }));
  await page.route("**/api/v1/account-features?**", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/v1/analytics?**", (route) =>
    route.fulfill({
      json: {
        accounts,
        content_total: 12,
        publication_total: 4,
        content: [],
        insights: [],
        summary: {
          followers: { value: 2430, measured: 3 },
          engagement: { value: 382, measured: 12 },
          visibility: { value: 8210, measured: 12 },
          reach: { value: 6320, measured: 4 },
          views: { value: 0, measured: 0 },
          impressions: { value: 8210, measured: 12 },
          published: 12,
        },
      },
    }),
  );
  await page.goto("/analytics");
  const open = page.getByTestId("analytics-export");
  await expect(open).toBeEnabled();
  const dialog = page.getByRole("dialog", { name: "Export analytics" });
  const excel = dialog.getByRole("button", { name: "Excel (with charts)" });
  const grouping = dialog.getByLabel("Group rows by");
  const linkedin = dialog.getByRole("checkbox", { name: /LinkedIn/ });
  await record(page, async () => {
    await open.click();
    await expect(excel).toBeVisible();
    await excel.hover();
    await page.waitForTimeout(450);
    await excel.click();
    await expect(excel).toHaveAttribute("aria-pressed", "true");
    await page.waitForTimeout(700);
    await grouping.click();
    const week = page.getByRole("option", { name: "Week", exact: true });
    await week.hover();
    await page.waitForTimeout(900);
    await week.click();
    await expect(grouping).toHaveText("Week");
    await page.waitForTimeout(650);
    await linkedin.click();
    await expect(linkedin).not.toBeChecked();
    await page.waitForTimeout(800);
    const download = dialog.getByRole("button", { name: "Download", exact: true });
    await expect(download).toBeEnabled();
    await download.hover();
  });
}
