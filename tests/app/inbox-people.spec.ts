import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { execute } from "./database";
import { authenticatePage, createWorkspace, registerUser } from "./helpers";

test("the Inbox says who someone is, opens their history and keeps a note", async ({
  page,
  request,
}) => {
  const auth = await registerUser(request, `people-${randomUUID()}@example.com`);
  const { id: ws } = await createWorkspace(request, auth.token, "Studio people");
  const account = randomUUID();
  const [oldest, answered, latest, first] = Array.from({ length: 4 }, () => randomUUID());
  const item = (id: string, author: string, name: string, body: string, days: number) =>
    `('${id}','${ws}','${account}','bluesky','${id}','comment','${body}','${author}','${name}',true,now()-interval '${days} days',now()-interval '${days} days',now())`;
  execute(`
    INSERT INTO social_accounts(id,workspace_id,slug,platform,account_id,account_username,access_token_encrypted,is_active)
      VALUES('${account}','${ws}','${account}','bluesky','did:plc:studio','studio.bsky.social','\\x00',true);
    INSERT INTO account_features(social_account_id,workspace_id,feature,enabled,decided_at)
      VALUES('${account}','${ws}','engagement',true,now());
    INSERT INTO engagement_items(id,workspace_id,social_account_id,platform,remote_id,kind,body,author_remote_id,author_name,can_reply,remote_created_at,created_at,last_seen_at) VALUES
      ${item(oldest, "did:plc:teresa", "Teresa", "Do you ship to Porto?", 60)},
      ${item(answered, "did:plc:teresa", "Teresa", "The blue one arrived whole.", 30)},
      ${item(latest, "did:plc:teresa", "Teresa", "Is there a class in January?", 0)},
      ${item(first, "did:plc:tiago", "Tiago", "Do you take commissions?", 0)};
    UPDATE engagement_items SET replied_at=now()-interval '29 days',reply_text='So glad to hear it.' WHERE id='${answered}';`);
  await authenticatePage(page, auth.token);
  await page.route("**/api/v1/engagement/refresh", (route) =>
    route.fulfill({ json: { status: "queued", queued: 0, job_ids: [] } }),
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/inbox/engagement?item=${first}`);
  const strip = page.getByTestId("person-strip");
  await expect(strip).toContainText("First time here");

  await page.locator(`[data-inbox-row="${latest}"]`).click();
  await expect(strip).toContainText("3 comments since");
  await expect(strip).toContainText("you last answered");

  // The history opens from the keyboard, newest first, and opens an entry in place.
  await page.keyboard.press("h");
  const history = page.getByTestId("person-history");
  await expect(history.locator("[data-moment]")).toHaveCount(3);
  await expect(history.locator("[data-moment]").first()).toContainText("class in January");
  await expect(history).toContainText("So glad to hear it.");
  await history.locator(`[data-moment="${oldest}"]`).click();
  await expect(page.locator("[data-inbox-conversation]")).toContainText("Do you ship to Porto?");
  await expect(history).toBeVisible();

  await strip.getByRole("button", { name: "Add a note", exact: true }).click();
  await page.getByRole("textbox", { name: "Note about Teresa" }).fill("Collects the blue glaze.");
  await page.keyboard.press("Enter");
  await expect(strip).toContainText("Collects the blue glaze.");
  await page.reload();
  await page.locator(`[data-inbox-row="${latest}"]`).click();
  await expect(strip).toContainText("Collects the blue glaze.");

  await page
    .getByTestId("communications-navigation")
    .getByRole("link", { name: "Regulars", exact: true })
    .click();
  await expect(page.getByText("On 3 days")).toBeVisible();
  await expect(page.getByText("Tiago", { exact: true })).toHaveCount(0);
});

test("the Inbox keeps no record of people where the network forbids it", async ({
  page,
  request,
}) => {
  const auth = await registerUser(request, `no-people-${randomUUID()}@example.com`);
  const { id: ws } = await createWorkspace(request, auth.token, "Closed network");
  const account = randomUUID();
  const comment = randomUUID();
  execute(`
    INSERT INTO social_accounts(id,workspace_id,slug,platform,account_id,account_username,access_token_encrypted,is_active)
      VALUES('${account}','${ws}','${account}','instagram','1789','studio','\\x00',true);
    INSERT INTO account_features(social_account_id,workspace_id,feature,enabled,decided_at)
      VALUES('${account}','${ws}','engagement',true,now());
    INSERT INTO engagement_items(id,workspace_id,social_account_id,platform,remote_id,kind,body,author_remote_id,author_name,can_reply,remote_created_at,created_at,last_seen_at)
      VALUES('${comment}','${ws}','${account}','instagram','${comment}','comment','Do you ship?','42','Teresa',true,now(),now(),now());`);
  await authenticatePage(page, auth.token);
  await page.route("**/api/v1/engagement/refresh", (route) =>
    route.fulfill({ json: { status: "queued", queued: 0, job_ids: [] } }),
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/inbox/engagement?item=${comment}`);
  await expect(page.locator("[data-inbox-conversation]")).toContainText("Do you ship?");
  const tabs = page.getByTestId("communications-navigation");
  await expect(tabs.getByRole("link", { name: "Reviews", exact: true })).toBeVisible();
  await expect(tabs.getByRole("link", { name: "Regulars", exact: true })).toHaveCount(0);
  await expect(page.getByTestId("person-strip")).toHaveCount(0);
});
