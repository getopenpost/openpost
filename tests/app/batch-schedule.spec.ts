import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { execute } from "./database";
import { authenticatePage, createWorkspace, createPublication, registerUser } from "./helpers";

test.beforeEach(async ({ page, request }) => {
  const { token } = await registerUser(request, `batch-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, token, "Studio");
  const settings = await request.patch(`/api/v1/workspaces/${workspace.id}/settings`, {
    headers: { Authorization: "Bearer " + token },
    data: { timezone: "America/New_York" },
  });
  expect(settings.ok()).toBe(true);
  // This account has no usable credentials. Preview must explain how to recover.
  const id = randomUUID();
  execute(
    `INSERT INTO social_accounts (id,workspace_id,slug,platform,account_id,account_username,access_token_encrypted,is_active) VALUES ('${id}','${workspace.id}','studio','x','${id}','studio','\\x00',true)`,
  );
  await createPublication(request, token, workspace.id, "Studio tour", {
    social_account_ids: [id],
  });
  await authenticatePage(page, token);
  await page.goto("/publications?tab=drafts&workspace_id=" + workspace.id);
  await page.getByRole("button", { name: "Select drafts", exact: true }).click();
  await page.getByRole("checkbox", { name: "Select post", exact: true }).check();
});

test("date range starts tomorrow in the workspace across spring forward", async ({ page }) => {
  // At 23:30 on March 9, adding 24 hours skips March 10 in New York.
  await page.clock.setFixedTime(new Date("2030-03-10T04:30:00Z"));
  await page.getByRole("button", { name: "Schedule selected" }).click();
  const dialog = page.getByRole("dialog", { name: "Schedule drafts" });
  await expect(dialog.getByLabel("Start date")).toHaveValue("2030-03-10", { timeout: 1500 });
  await expect(dialog.getByLabel("End date")).toHaveValue("2030-03-23");
});

test("posting slots ignore cleared manual timing fields", async ({ page }) => {
  await page.getByRole("button", { name: "Schedule selected" }).click();
  const dialog = page.getByRole("dialog", { name: "Schedule drafts" });
  await dialog.getByLabel("Time", { exact: true }).fill("");
  await dialog.getByLabel("Days between posts").fill("");
  await dialog.getByRole("checkbox", { name: "Use workspace posting slots" }).click();
  const response = page.waitForResponse((r) => r.url().endsWith("/batch-schedule/preview"), {
    timeout: 4500,
  });
  await dialog.getByRole("button", { name: "Preview dates" }).click();
  const result = await response;
  expect(result.ok(), await result.text()).toBe(true);
  await expect(dialog.getByRole("button", { name: "Change dates" })).toBeVisible();
});

test("preview explains how to reconnect and leaves blocked drafts unchecked", async ({ page }) => {
  await page.getByRole("button", { name: "Schedule selected" }).click();
  const dialog = page.getByRole("dialog", { name: "Schedule drafts" });
  await dialog.getByRole("button", { name: "Preview dates" }).click();
  const entry = dialog.getByRole("checkbox", { name: /Studio tour/ });
  await expect(entry).toBeDisabled();
  await expect(entry).not.toBeChecked();
  await expect(dialog.getByText(/reconnect.*account/i)).toBeVisible({ timeout: 2000 });
  await expect(dialog.getByRole("button", { name: "Schedule selected posts" })).toBeDisabled();
});
