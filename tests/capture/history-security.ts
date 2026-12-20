import { expect, type APIRequestContext, type Page } from "@playwright/test";
import { execute } from "../app/database";
import { createPublication } from "../app/helpers";
import { studio, studioAccount, type RecordScene } from "./studio-fixture";

export async function historyDemo(page: Page, request: APIRequestContext, record: RecordScene) {
  const email = "alex.jones@studio.example";
  const { token, workspaceId } = await studio(page, request, email);
  const account = studioAccount(workspaceId, "x");
  execute(`UPDATE users SET display_name='Alex Jones' WHERE email='${email}';`);
  const post = await createPublication(
    request,
    token,
    workspaceId,
    "Our open studio is back in May.",
    {
      title: "Open studio",
    },
  );
  for (const edit of [
    { source_text: "Our open studio is back on 8 May." },
    { renditions: [{ social_account_id: account }] },
    { source_text: "Join us on 8 May for a first look at the new prints in our studio." },
  ]) {
    const response = await request.put(`/api/v1/publications/${post.id}`, {
      headers: { Authorization: `Bearer ${token}` },
      data: { expected_revision: post.revision, ...edit },
    });
    await expect(response).toBeOK();
    post.revision = (await response.json()).revision;
  }
  execute(
    `UPDATE publications SET created_at=now()-interval '2 days' WHERE id='${post.id}';
     UPDATE draft_revision_changes SET created_at=now()-(4-revision)*interval '3 hours'
     WHERE aggregate_type='publication' AND aggregate_id='${post.id}';
     UPDATE publication_lifecycle_events AS saved
     SET created_at=post.created_at - interval '1 second'
     FROM publications AS post
     WHERE saved.publication_id=post.id AND post.id='${post.id}' AND saved.type='draft_created';
     UPDATE publication_lifecycle_events AS saved
     SET created_at=change.created_at - interval '1 second'
     FROM draft_revision_changes AS change
     WHERE saved.publication_id='${post.id}' AND saved.type='draft_updated'
       AND change.aggregate_type='publication' AND change.aggregate_id=saved.publication_id
       AND change.revision=(saved.metadata_json->>'revision')::int;`,
  );
  await page.goto(`/publications/${post.id}`);
  const settings = page.getByRole("button", { name: "Post settings", exact: true }).first();
  await expect(settings).toBeVisible();
  await record(page, async () => {
    await settings.click();
    const history = page.getByRole("button", { name: "Version history", exact: true });
    await page.waitForTimeout(400);
    await history.hover();
    await page.waitForTimeout(750);
    await history.click();
    const drawer = page.getByTestId("publication-history-drawer");
    await expect(drawer.getByRole("listitem")).toHaveText([
      /Revision 4/,
      /Draft saved/,
      /Revision 3/,
      /Draft saved/,
      /Revision 2/,
      /Draft saved/,
      /Revision 1.*Post created/s,
      /Draft saved/,
    ]);
    await page.waitForTimeout(1800);
  });
}

export async function securityDemo(page: Page, request: APIRequestContext, record: RecordScene) {
  const email = "sam@studio.example";
  await studio(page, request, email);
  execute(
    `UPDATE user_sessions SET user_agent='Mozilla/5.0 (Macintosh) Chrome/141.0', ip_address='192.0.2.18'
     WHERE user_id=(SELECT id FROM users WHERE email='${email}');`,
  );
  await page.goto("/settings?tab=security");
  const steps = page.getByTestId("totp-setup-steps");
  const sessions = page.getByTestId("auth-session-list");
  await expect(sessions).toBeVisible();
  await expect(steps).toBeInViewport();
  await record(page, async () => {
    await steps.getByText("Setup steps", { exact: true }).click();
    await expect(steps.getByRole("list")).toBeVisible();
    await page.waitForTimeout(1500);
    await sessions.evaluate((element) => {
      const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
      element.scrollIntoView({ block: "end", behavior: reduced ? "instant" : "smooth" });
    });
    await expect(sessions).toBeInViewport({ ratio: 0.99 });
    await expect(steps).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole("heading", { name: "Active sessions" })).toBeInViewport();
    await expect(
      page.getByRole("button", { name: "Review account deletion" }),
    ).not.toBeInViewport();
    await sessions.hover();
    await page.waitForTimeout(1400);
  });
}
