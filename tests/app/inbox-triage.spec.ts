import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { authenticatePage, createWorkspace, registerUser } from "./helpers";
import { execute } from "./database";

test("Workspace comment labels stay optional and suspected spam can be restored", async ({
  page,
  request,
}) => {
  test.setTimeout(120000);
  const errors: string[] = [];
  page.on("pageerror", (error) => {
    // Leaving a page aborts its in-flight route imports; the next page shows it recovered.
    if (error.message.includes("Failed to fetch dynamically imported module")) return;
    errors.push(error.message);
  });
  const auth = await registerUser(request, `triage-${randomUUID()}@example.com`);
  const { id: ws } = await createWorkspace(request, auth.token, "Studio inbox");
  const account = randomUUID(),
    lead = randomUUID(),
    spam = randomUUID();
  // An Inbox with no account and no comments shows no filters.
  execute(`
 INSERT INTO social_accounts(id,workspace_id,slug,platform,account_id,account_username,access_token_encrypted,is_active) VALUES('${account}','${ws}','${account}','bluesky','did:plc:triage','studio.bsky.social','\\x00',true);
 INSERT INTO account_features(social_account_id,workspace_id,feature,enabled,decided_at) VALUES('${account}','${ws}','engagement',true,now());
 `);
  await authenticatePage(page, auth.token);
  await page.route("**/api/v1/engagement/refresh", (route) =>
    route.fulfill({ json: { status: "queued", queued: 0, job_ids: [] } }),
  );
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "light" });
  await page.goto("/inbox/engagement");
  const filters = page.getByRole("button", { name: /^Filters/ });
  await filters.click();
  await expect(page.getByRole("checkbox", { name: "Archived", exact: true })).toBeVisible();
  await expect(page.getByText("Comment labels", { exact: true })).toHaveCount(0);
  await page.screenshot({ path: "tmp/ux-review/triage-before.png" });
  await page.goto(`/settings?tab=general&workspace=${ws}`);
  const toggle = page.getByRole("switch", { name: "Label new public comments" });
  await expect(toggle).not.toBeChecked();
  await toggle.focus();
  await page.keyboard.press("Space");
  await expect(toggle).toBeChecked();
  await expect(toggle).toBeEnabled();
  await page.reload();
  await expect(toggle).toBeChecked();
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 820 });
    await toggle.scrollIntoViewIfNeeded();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
      .toBeLessThanOrEqual(width);
    await page.screenshot({
      path: `tmp/ux-review/triage-settings-${width}.png`,
      animations: "disabled",
    });
  }
  // Seed stored results without contacting a decision provider.
  execute(`
 INSERT INTO engagement_items(id,workspace_id,social_account_id,platform,remote_id,kind,body,author_name,can_reply,last_seen_at) VALUES
 ('${lead}','${ws}','${account}','bluesky','${lead}','comment','Quanto custa?','Marta',true,now()),
 ('${spam}','${ws}','${account}','bluesky','${spam}','comment','Try my promotion','Jo',true,now());
 INSERT INTO engagement_comment_triage(workspace_id,engagement_item_id,content_fingerprint,intent,needs_reply,suspected_spam) VALUES
 ('${ws}','${lead}','a','lead',true,false),('${ws}','${spam}','b','other',false,true);
 `);
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.goto("/inbox/engagement");
  const row = (id: string) => page.locator(`[data-inbox-row="${id}"]`);
  const conversation = page.locator("[data-inbox-conversation]");
  const clear = conversation.getByRole("button", { name: "Not spam" });
  await row(lead).click();
  await expect(conversation).toContainText("Lead");
  await expect(conversation).toContainText("Needs reply");
  await row(spam).click();
  await expect(conversation).toContainText("Suspected spam");
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 820 });
    if (width === 320) {
      await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
      await page.evaluate(() => localStorage.setItem("mode-watcher-mode", "dark"));
      await page.goto(`/inbox/engagement?item=${spam}`);
      await expect(clear).toBeVisible();
      await expect(page.locator("html")).toHaveCSS("color-scheme", "dark");
      await page.evaluate(() => {
        document.documentElement.dir = "rtl";
      });
    }
    await expect(clear).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
      .toBeLessThanOrEqual(width);
    await page.screenshot({ path: `tmp/ux-review/triage-${width}.png` });
    // Narrow windows show one thing at a time.
    if (width < 1024) await conversation.getByRole("button", { name: "Back to inbox" }).click();
    await filters.click();
    const select = page.locator('[aria-labelledby="comment-label-filter"]');
    await expect(select).toBeVisible();
    const bounds = await select.boundingBox();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
    await page.screenshot({ path: `tmp/ux-review/triage-filters-${width}.png` });
    if (width !== 320) {
      await page.keyboard.press("Escape");
      await row(spam).click();
    }
  }
  await page.locator('[aria-labelledby="comment-label-filter"]').click();
  await page.getByRole("option", { name: "Suspected spam" }).click();
  await page.keyboard.press("Escape");
  await expect(row(lead)).toHaveCount(0);
  await row(spam).click();
  await clear.click();
  await expect(row(spam)).toHaveCount(0);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(row(spam)).toHaveAttribute("data-unread", "true");
  await clear.click();
  await expect(row(spam)).toHaveCount(0);
  await page.goto(`/inbox/engagement?item=${spam}`);
  await expect(row(spam)).toHaveAttribute("data-unread", "true");
  await expect(conversation).toContainText("Try my promotion");
  await expect(clear).toHaveCount(0);
  expect(errors).toEqual([]);
});
