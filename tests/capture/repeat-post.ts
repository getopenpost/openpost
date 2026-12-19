import { randomUUID } from "node:crypto";
import { expect, type APIRequestContext, type Page } from "@playwright/test";
import { execute } from "../app/database";
import { authenticatePage, createPublication, createWorkspace, registerUser } from "../app/helpers";

export async function repeatPostDemo(
  page: Page,
  request: APIRequestContext,
  record: (page: Page, action: () => Promise<void>) => Promise<void>,
) {
  const { token } = await registerUser(request, "alex@studio.example");
  const workspace = await createWorkspace(request, token, "Studio");
  const account = randomUUID();
  execute(
    `INSERT INTO social_accounts (id,workspace_id,slug,platform,account_id,account_username,access_token_encrypted,is_active) VALUES ('${account}','${workspace.id}','studio','x','${account}','studio','\\x00',true);`,
  );
  const post = await createPublication(
    request,
    token,
    workspace.id,
    "Join our weekly design critique",
    {
      social_account_ids: [account],
    },
  );
  execute(
    `UPDATE publications SET status='published', actual_run_at=CURRENT_TIMESTAMP WHERE id='${post.id}';
     UPDATE renditions SET status='published' WHERE publication_id='${post.id}';`,
  );
  await authenticatePage(page, token);
  await page.goto(`/publications/${post.id}`);
  const actions = page.getByRole("button", { name: "Post actions", exact: true });
  await expect(actions).toBeVisible();
  await record(page, async () => {
    await actions.click();
    await page.waitForTimeout(1000);
    await page.getByRole("menuitem", { name: "Repeat this post" }).click();
    const dialog = page.getByRole("dialog", { name: "Repeat this post" });
    await expect(dialog.getByRole("button", { name: "How often" })).toHaveText("Every week");
    await page.waitForTimeout(2200);
    const saved = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === "/api/v1/workflows",
    );
    await dialog.getByRole("button", { name: "Create workflow draft" }).click();
    const workflow = await (await saved).json();
    expect(workflow).toMatchObject({
      enabled: false,
      published_revision: 0,
      definition: { source: { kind: "interval", interval_minutes: 10080 } },
    });
    expect(workflow.definition.steps[0].inputs.source_publication_id.literal).toBe(post.id);
    await expect(page).toHaveURL(new RegExp("/workflows/" + workflow.id + "$"));
    await expect(page.getByRole("textbox", { name: "Workflow name", exact: true })).toHaveValue(
      "Repeat Join our weekly design critique",
    );
  });
}
