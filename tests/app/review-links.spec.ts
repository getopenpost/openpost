import { randomUUID } from "node:crypto";
import type { APIRequestContext, Browser, TestInfo } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { execute } from "./database";
import { authenticatePage, createPublication, createWorkspace, registerUser } from "./helpers";

async function studio(request: APIRequestContext, posts: string[]) {
  const owner = await registerUser(request, `review-link-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, owner.token, "Studio");
  const accountID = randomUUID();
  // Connecting an account needs a provider OAuth round trip; the suites seed one directly.
  execute(
    `INSERT INTO social_accounts (id,workspace_id,slug,platform,account_id,account_username,access_token_encrypted,is_active) VALUES ('${accountID}','${workspace.id}','link-${accountID}','bluesky','${accountID}','studio.bsky.social','\\x00',true);`,
  );
  const drafts = [];
  for (const text of posts)
    drafts.push(
      await createPublication(request, owner.token, workspace.id, text, {
        social_account_ids: [accountID],
      }),
    );
  return { token: owner.token, workspaceID: workspace.id, drafts };
}

/** The client: a phone, another browser and no account. */
async function openAsClient(browser: Browser, testInfo: TestInfo, link: string) {
  const context = await browser.newContext({
    baseURL: testInfo.project.use.baseURL,
    viewport: { width: 390, height: 780 },
    serviceWorkers: "block",
  });
  const page = await context.newPage();
  const token = link.split("#link=")[1];
  const leaks: string[] = [];
  page.on("request", (sent) => {
    if (sent.url().includes(token) || sent.headers().referer?.includes(token))
      leaks.push(sent.url());
  });
  await page.goto(link);
  await expect(page).toHaveURL(/\/approve$/);
  return { page, leaks, close: () => context.close() };
}

test("a client without an account answers every post through one link", async ({
  page,
  request,
  browser,
}, testInfo) => {
  const { token, workspaceID, drafts } = await studio(request, ["First cup", "Second cup"]);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await authenticatePage(page, token);
  await page.goto(`/publications?tab=drafts&workspace_id=${workspaceID}`);
  await page.getByRole("button", { name: "Select drafts", exact: true }).click();
  for (const box of await page.getByRole("checkbox", { name: "Select post", exact: true }).all())
    await box.check();
  await page.getByRole("button", { name: "Send to client", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Send to client" });
  await expect(
    dialog.getByText(/^Anyone with this link can approve these posts until /),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Copy link", exact: true }).click();
  await expect(dialog.getByText("It isn’t shown again.")).toBeVisible();
  const link = await page.evaluate(() => navigator.clipboard.readText());
  await dialog.getByRole("button", { name: "Done", exact: true }).click();

  const client = await openAsClient(browser, testInfo, link);
  await expect(client.page.getByRole("heading", { level: 1 })).toHaveText(
    "Studio asks for your approval",
  );
  await client.page.getByRole("button", { name: "1 of 2", exact: true }).click();
  await expect(client.page.getByText("Look at every post first")).toBeVisible();
  await expect(client.page.getByRole("button", { name: "Approve all" })).toHaveCount(0);

  await client.page.getByRole("button", { name: /^First cup/ }).click();
  await client.page.getByRole("button", { name: "Ask for a change", exact: true }).click();
  await client.page.getByLabel("What would you like to change?").fill("<b>Warmer</b> photo");
  await client.page.getByLabel("Your name").fill("Marta");
  await client.page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(client.page.getByRole("button", { name: "2 of 2", exact: true })).toBeVisible();
  // The name is asked for once.
  await client.page.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(client.page.getByText("All done. Studio has your answers.")).toBeVisible();
  expect(client.leaks).toEqual([]);

  await page.goto(`/publications/${drafts[0].id}?workspace_id=${workspaceID}`);
  await page.getByRole("button", { name: "Post settings", exact: true }).first().click();
  await page.getByRole("button", { name: "Changes requested", exact: true }).click();
  const review = page.getByRole("dialog", { name: "Client review" });
  await expect(review.getByText("Marta asked for a change, through a link")).toBeVisible();
  await expect(review.getByText("<b>Warmer</b> photo")).toBeVisible();
  // The new version returns to the page the client already has.
  await review.getByRole("button", { name: "Send to client", exact: true }).click();
  await expect(review.getByText("Waiting for an answer through a link")).toBeVisible();
  await client.page.goto(link);
  await expect(client.page.getByText("This is the new version.")).toBeVisible();
  await client.close();
});

test("a link never approves a version its reader did not see, and stops at once", async ({
  page,
  request,
  browser,
}, testInfo) => {
  const { token, workspaceID, drafts } = await studio(request, ["Old words"]);
  // Only a signed-in browser may make a link, so the request carries its session cookie.
  await authenticatePage(page, token);
  await page.goto(`/review?workspace_id=${workspaceID}`);
  const made = await page.evaluate(
    async (body) => {
      const response = await fetch("/api/v1/review-links", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      return { ok: response.ok, body: await response.json() };
    },
    {
      workspace_id: workspaceID,
      note: "",
      days: 7,
      publications: [{ id: drafts[0].id, expected_revision: drafts[0].revision }],
    },
  );
  expect(made.ok, JSON.stringify(made.body)).toBe(true);
  const link = `/approve#link=${made.body.token}`;
  const client = await openAsClient(browser, testInfo, link);
  await expect(client.page.getByRole("button", { name: "Approve", exact: true })).toBeVisible();

  const current = await request.get(`/api/v1/publications/${drafts[0].id}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const edited = await request.put(`/api/v1/publications/${drafts[0].id}`, {
    headers: { Authorization: `Bearer ${token}` },
    data: { expected_revision: (await current.json()).revision, source_text: "New words" },
  });
  expect(edited.ok(), await edited.text()).toBe(true);
  await client.page.getByRole("button", { name: "Approve", exact: true }).click();
  await client.page.getByLabel("Your name").fill("Marta");
  await client.page.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(client.page.getByText("Studio is changing this post.")).toBeVisible();
  await expect(client.page.getByText("New words")).toHaveCount(0);

  await page.reload();
  const row = page.getByRole("region", { name: "Review links" }).getByRole("listitem");
  await row.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(row.getByText(/^Stopped/)).toBeVisible();
  await client.page.goto(link);
  await expect(client.page.getByRole("heading", { name: "This link has ended" })).toBeVisible();
  await client.close();
});
