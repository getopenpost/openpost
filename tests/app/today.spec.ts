import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { execute } from "./database";
import { authenticatePage, createPublication, createWorkspace, registerUser } from "./helpers";

/** A zone where it is midday now, so a whole day fits around the test whenever it runs. */
function middayZone(now: Date): string {
  const offset = 12 - now.getUTCHours();
  // Etc zones count the other way round: Etc/GMT-3 is three hours ahead.
  return offset === 0 ? "UTC" : `Etc/GMT${offset > 0 ? "-" : "+"}${Math.abs(offset)}`;
}

test("a day is settled and moved on Today", async ({ page, request }) => {
  const auth = await registerUser(request, `today-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, auth.token, "Today E2E");
  const now = new Date();
  const timezone = middayZone(now);
  const settings = await request.patch(`/api/v1/workspaces/${workspace.id}/settings`, {
    headers: { Authorization: `Bearer ${auth.token}` },
    data: { timezone },
  });
  expect(settings.ok(), await settings.text()).toBe(true);
  const account = randomUUID();
  const hour = (offset: number) => {
    const at = new Date(now.getTime() + offset * 3_600_000);
    at.setUTCMinutes(0, 0, 0);
    return at.toISOString();
  };
  const write = (words: string, fields = {}) =>
    createPublication(request, auth.token, workspace.id, words, fields);
  const sent = await write("The morning post");
  const failed = await write("The refused post");
  const next = await write("The afternoon post", { scheduled_at: hour(3) });
  const outcome = (id: string, status: string, at: string, error = "") => `
    UPDATE publications SET status='${status}',scheduled_at='${at}' WHERE id='${id}';
    INSERT INTO renditions(id,publication_id,social_account_id,target_key,platform,profile,status,body,error_message)
      VALUES('${randomUUID()}','${id}','${account}','post','bluesky','short_text','${status}','','${error}');`;
  const comment = randomUUID();
  execute(`
    INSERT INTO social_accounts(id,workspace_id,slug,platform,account_id,account_username,access_token_encrypted,is_active)
      VALUES('${account}','${workspace.id}','${account}','bluesky','did:plc:today','studio.bsky.social','\\x00',true);
    INSERT INTO account_features(social_account_id,workspace_id,feature,enabled,decided_at)
      VALUES('${account}','${workspace.id}','engagement',true,now());
    INSERT INTO engagement_items(id,workspace_id,social_account_id,platform,remote_id,kind,body,author_name,can_reply,last_seen_at)
      VALUES('${comment}','${workspace.id}','${account}','bluesky','${comment}','comment','Can I reserve the green one?','Clara',true,now());
    ${outcome(sent.id, "published", hour(-3))}
    UPDATE publications SET actual_run_at=scheduled_at WHERE id='${sent.id}';
    ${outcome(failed.id, "failed", hour(-1), "Bluesky refused the picture.")}
    ${outcome(next.id, "scheduled", hour(3))}`);
  await authenticatePage(page, auth.token);
  // The reply would go to a real network, so it stops here.
  await page.route(`**/api/v1/engagement/${comment}/actions`, async (route) => {
    execute(`UPDATE engagement_items SET replied_at=now() WHERE id='${comment}'`);
    await route.fulfill({ json: { job_id: "", status: "queued" } });
  });
  await page.goto("/today");

  const line = page.getByTestId("today-line");
  const card = (state: string) => line.locator(`[data-today-card="${state}"]`);
  await expect(card("sent")).toContainText("The morning post");
  await expect(card("failed")).toContainText("The refused post");
  await expect(card("next")).toContainText("The afternoon post");
  await expect(card("next")).toContainText("Up next");

  // Settling something says what happened, then it leaves and the number goes down.
  const needs = page.getByTestId("today-needs");
  await expect(needs).toContainText("Bluesky refused the picture.");
  await expect(needs.getByRole("button", { name: "Edit and retry", exact: true })).toBeVisible();
  await expect(page.getByTestId("today-count")).toHaveText("2");
  await needs.getByRole("button", { name: "Reply to Clara", exact: true }).click();
  await page.keyboard.type("Yes, it is yours.");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(needs).toContainText("Replied");
  await expect(page.getByTestId("today-count")).toHaveText("1");
  await expect(needs).not.toContainText("Can I reserve the green one?");

  // The keyboard moves a post. Escape leaves it where it was.
  const afternoon = line.getByRole("link", { name: /The afternoon post/ });
  const time = card("next").locator("time");
  const planned = await time.innerText();
  await afternoon.focus();
  await page.keyboard.press("Alt+ArrowRight");
  await page.keyboard.press("Escape");
  await expect(time).toHaveText(planned);

  const moved = page.waitForResponse(
    (response) =>
      response.url().includes(`/api/v1/publications/${next.id}`) &&
      response.request().method() !== "GET",
  );
  const box = await card("next").boundingBox();
  if (!box) throw new Error("The next post is not on the line");
  await page.mouse.move(box.x + 60, box.y + 50);
  await page.mouse.down();
  await page.mouse.move(box.x + 160, box.y + 50, { steps: 6 });
  await page.mouse.up();
  expect((await moved).ok()).toBe(true);
  await expect(time).not.toHaveText(planned);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(time).toHaveText(planned);
});
