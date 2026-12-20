import { expect, type APIRequestContext, type Page } from "@playwright/test";
import { clickComposerDeliveryAction, createPublication, expectPostText } from "../app/helpers";
import { studio, studioAccount, type RecordScene } from "./studio-fixture";

export async function workspaceDemo(page: Page, request: APIRequestContext, record: RecordScene) {
  await studio(page, request, "ella@studio.example");
  await page.goto("/studio");
  const switcher = page.getByTestId("workspace-menu-trigger");
  await expect(switcher).toHaveAccessibleName("Switch workspace: Acorn Studio");
  await page.waitForTimeout(450);
  await record(page, async () => {
    await switcher.click();
    const create = page.getByRole("menuitem", { name: "Create workspace" });
    await create.hover();
    await page.waitForTimeout(900);
    await create.click();
    const dialog = page.getByRole("dialog", { name: "Create workspace" });
    await dialog.getByLabel("Workspace name").pressSequentially("Winter collection", { delay: 80 });
    await page.waitForTimeout(600);
    await dialog.getByRole("button", { name: "Create workspace" }).click();
    await expect(dialog).toBeHidden();
    await expect(switcher).toHaveAccessibleName("Switch workspace: Winter collection");
    await page.waitForTimeout(850);
    await switcher.click();
    const selected = page.getByRole("menuitem", { name: /Winter collection/ });
    await expect(selected.locator('[data-theme-icon="check"]')).toBeVisible();
  });
}

export async function scheduleDemo(page: Page, request: APIRequestContext, record: RecordScene) {
  const { token, workspaceId } = await studio(page, request, "noah@studio.example");
  const account = studioAccount(workspaceId, "bluesky");
  const copy = "Our winter prints are here. Visit the studio this Friday for a first look.";
  const post = await createPublication(request, token, workspaceId, copy, {
    title: "Winter collection",
    social_account_ids: [account],
  });
  await page.goto(`/publications/${post.id}`);
  await page.getByRole("button", { name: "Toggle sidebar", exact: true }).press("Enter");
  await expectPostText(page.getByRole("textbox", { name: "Post text", exact: true }), copy);
  const menu = page.getByTestId("composer-delivery-menu");
  await expect(menu).toBeEnabled();
  await page.waitForTimeout(450);
  await record(page, async () => {
    await menu.click();
    await page.getByRole("menuitem", { name: "Schedule", exact: true }).hover();
    await page.waitForTimeout(850);
    await clickComposerDeliveryAction(page, "Schedule");
    const dialog = page.getByTestId("schedule-dialog-shell");
    const time = dialog.getByLabel("Publish time", { exact: true });
    await expect(time).toHaveValue("");
    await page.waitForTimeout(1300);
    const tomorrow = dialog.getByRole("button", { name: /^Tomorrow / });
    await tomorrow.hover();
    await page.waitForTimeout(700);
    await tomorrow.click();
    await expect(time).toHaveValue("09:00");
    await expect(dialog.getByRole("button", { name: "Schedule", exact: true })).toBeEnabled();
  });
}
