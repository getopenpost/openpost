import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { execute } from "./database";
import { authenticatePage, createPublication, createWorkspace, registerUser } from "./helpers";

test("last week becomes a post with its image", async ({ page, request }) => {
  const auth = await registerUser(request, `week-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, auth.token, "Week E2E");
  const settings = await request.patch(`/api/v1/workspaces/${workspace.id}/settings`, {
    headers: { Authorization: `Bearer ${auth.token}` },
    data: { timezone: "UTC", week_start: 1 },
  });
  expect(settings.ok(), await settings.text()).toBe(true);
  // Midday on the Wednesday of last week, and of the week before it.
  const wednesday = new Date();
  wednesday.setUTCDate(wednesday.getUTCDate() - ((wednesday.getUTCDay() + 6) % 7) - 5);
  wednesday.setUTCHours(12, 0, 0, 0);
  const before = new Date(wednesday.getTime() - 7 * 86_400_000);
  for (const at of [wednesday, wednesday, before]) {
    const post = await createPublication(request, auth.token, workspace.id, "A sent post");
    execute(`UPDATE publications SET status='published',scheduled_at='${at.toISOString()}',
      actual_run_at='${at.toISOString()}' WHERE id='${post.id}'`);
  }
  const account = randomUUID();
  execute(`INSERT INTO social_accounts(id,workspace_id,slug,platform,account_id,account_username,access_token_encrypted,is_active)
    VALUES('${account}','${workspace.id}','${account}','bluesky','did:plc:week','week.bsky.social','\\x00',true)`);
  await authenticatePage(page, auth.token);
  await page.goto("/analytics");
  await page.getByRole("link", { name: "Your week", exact: true }).click();

  // Nothing measured the views, so the week has two facts and the image.
  const recap = page.getByTestId("week-recap");
  await expect(recap).toContainText("posts sent");
  await expect(recap).toContainText("1 the week before");
  await expect(recap).not.toContainText("times your posts were seen");
  await page.keyboard.press("ArrowRight");
  await expect(page.getByText("weeks in a row with a post")).toBeInViewport();
  await page.keyboard.press("End");

  const image = page.getByTestId("week-card-image");
  await expect(image).toHaveAttribute("alt", /2 posts sent/);
  const preview = await image.getAttribute("src");
  await page.getByText("OpenPost mark", { exact: true }).click();
  await expect(image).not.toHaveAttribute("src", preview ?? "");

  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download", exact: true }).click();
  expect((await download).suggestedFilename()).toMatch(/^week-\d{4}-\d{2}-\d{2}\.png$/);

  await page.getByRole("button", { name: "Post it", exact: true }).click();
  const composer = page.getByTestId("compose-shell").first();
  await expect(composer).toContainText("The week in numbers: 2 posts sent");
  await expect(composer.getByRole("img", { name: /2 posts sent/ }).first()).toBeVisible();
});
