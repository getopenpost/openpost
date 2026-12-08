import { randomUUID } from "node:crypto";
import type { APIRequestContext, Browser, Page, TestInfo } from "@playwright/test";
import { expect, test } from "@playwright/test";
import sharp from "sharp";
import { execute } from "./database";
import { addWorkspaceMember, authenticatePage, createWorkspace, registerUser } from "./helpers";

type Fixture = {
  ownerToken: string;
  workspaceID: string;
  accountID: string;
  client: { token: string; userID: string; email: string };
};

async function reviewWorkspace(request: APIRequestContext, name: string): Promise<Fixture> {
  const owner = await registerUser(request, `review-owner-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, owner.token, name);
  const accountID = randomUUID();
  // Connecting an account needs a provider OAuth round trip; the suites seed one directly.
  execute(
    `INSERT INTO social_accounts (id,workspace_id,slug,platform,account_id,account_username,access_token_encrypted,is_active) VALUES ('${accountID}','${workspace.id}','review-${accountID}','bluesky','${accountID}','brand.bsky.social','\\x00',true);`,
  );
  const email = `review-client-${randomUUID()}@example.com`;
  const client = await addWorkspaceMember(request, owner.token, workspace.id, email, "client");
  return {
    ownerToken: owner.token,
    workspaceID: workspace.id,
    accountID,
    client: { ...client, email },
  };
}

async function draft(
  request: APIRequestContext,
  fixture: Fixture,
  text: string,
  mediaIDs: string[] = [],
) {
  const response = await request.post("/api/v1/publications", {
    headers: { Authorization: `Bearer ${fixture.ownerToken}` },
    data: {
      workspace_id: fixture.workspaceID,
      title: text,
      content_profile: "short_text",
      source_text: text,
      social_account_ids: [fixture.accountID],
      media: mediaIDs.map((media_id) => ({ media_id })),
    },
  });
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()) as { id: string; revision: number };
}

async function sendForReview(
  request: APIRequestContext,
  fixture: Fixture,
  posts: Array<{ id: string; revision: number }>,
) {
  const response = await request.post("/api/v1/publication-reviews", {
    headers: { Authorization: `Bearer ${fixture.ownerToken}` },
    data: {
      workspace_id: fixture.workspaceID,
      reviewer_id: fixture.client.userID,
      note: "",
      publications: posts.map((post) => ({ id: post.id, expected_revision: post.revision })),
    },
  });
  expect(response.ok(), await response.text()).toBe(true);
}

async function setReviewOnly(request: APIRequestContext, fixture: Fixture) {
  const response = await request.patch(`/api/v1/workspaces/${fixture.workspaceID}/settings`, {
    headers: { Authorization: `Bearer ${fixture.ownerToken}` },
    data: { client_review_only: true },
  });
  expect(response.ok(), await response.text()).toBe(true);
}

async function clientPage(browser: Browser, testInfo: TestInfo, token: string): Promise<Page> {
  const context = await browser.newContext({ baseURL: testInfo.project.use.baseURL });
  const page = await context.newPage();
  await authenticatePage(page, token);
  return page;
}

function inboxItem(page: Page, text: string) {
  return page.getByRole("listitem").filter({ hasText: text });
}

test.describe("client review", () => {
  test("an editor sends two drafts in one step and the client approves them all", async ({
    page,
    request,
    browser,
  }, testInfo) => {
    const fixture = await reviewWorkspace(request, "Batch review E2E");
    await draft(request, fixture, "Spring launch teaser");
    await draft(request, fixture, "Behind the scenes photo set");

    await authenticatePage(page, fixture.ownerToken);
    await page.goto(`/publications?tab=drafts&workspace_id=${fixture.workspaceID}`);
    await page.getByRole("button", { name: "Select drafts", exact: true }).click();
    const checkboxes = page.getByRole("checkbox", { name: "Select post", exact: true });
    await expect(checkboxes).toHaveCount(2);
    await checkboxes.nth(0).check();
    await checkboxes.nth(1).check();
    await page.getByRole("button", { name: "Send to client", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Send to client" });
    await expect(dialog.getByText("Spring launch teaser")).toBeVisible();
    await expect(dialog.getByText("Behind the scenes photo set")).toBeVisible();
    await dialog.getByRole("button", { name: "Send 2 posts", exact: true }).click();
    await expect(page.getByText(/^Sent 2 posts to .+\.$/)).toBeVisible();
    await expect(dialog).toBeHidden();

    const client = await clientPage(browser, testInfo, fixture.client.token);
    await client.goto(`/review?workspace_id=${fixture.workspaceID}`);
    await expect(client.getByRole("heading", { level: 1, name: "Review" })).toBeVisible();
    await expect(inboxItem(client, "Spring launch teaser")).toBeVisible();
    await expect(inboxItem(client, "Behind the scenes photo set")).toBeVisible();
    await expect(inboxItem(client, "Spring launch teaser")).toContainText(/Sent by .+ on /);
    await client.getByRole("button", { name: "Approve all", exact: true }).click();
    const confirm = client.getByRole("dialog", { name: "Approve all" });
    await expect(confirm).toContainText("Approve all 2 posts as they were sent?");
    await confirm.getByRole("button", { name: "Approve all", exact: true }).click();
    await expect(client.getByText("Nothing is waiting for your review.")).toBeVisible();
    await client.context().close();

    await page.goto(`/publications?tab=drafts&workspace_id=${fixture.workspaceID}`);
    await expect(page.getByText("Client approved", { exact: true })).toHaveCount(2);
  });

  test("review-only access confines the client to their review inbox", async ({
    page,
    request,
    browser,
  }, testInfo) => {
    const fixture = await reviewWorkspace(request, "Review only E2E");
    const sent = await draft(request, fixture, "Post sent to the client");
    const hidden = await draft(request, fixture, "Private internal draft");
    await sendForReview(request, fixture, [sent]);

    await authenticatePage(page, fixture.ownerToken);
    await page.goto(`/settings?tab=general&workspace=${fixture.workspaceID}`);
    const toggle = page.getByRole("checkbox", { name: "Review-only client access", exact: true });
    await expect(toggle).not.toBeChecked();
    await toggle.check();
    await page.getByRole("button", { name: "Save changes", exact: true }).click();
    await page.reload();
    await expect(toggle).toBeChecked();

    const client = await clientPage(browser, testInfo, fixture.client.token);
    await client.goto("/");
    await expect(client).toHaveURL(/\/review(\?|$)/);
    await expect(inboxItem(client, "Post sent to the client")).toBeVisible();
    const navigation = client.getByRole("navigation").first();
    // The sidebar names the destination with the number of posts waiting.
    await expect(
      client.getByRole("link", { name: "Review, 1 waiting", exact: true }).first(),
    ).toBeVisible();
    for (const name of ["Media", "Accounts", "Inbox", "Automations"])
      await expect(navigation.getByRole("link", { name, exact: true })).toHaveCount(0);

    await client.goto("/media");
    await expect(client).toHaveURL(/\/review(\?|$)/);

    await client.goto(`/publications/${hidden.id}?workspace_id=${fixture.workspaceID}`);
    await expect(client.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(client.getByText("Private internal draft")).toHaveCount(0);
    await client.context().close();
  });

  test("a client's requested changes reach the author in the composer", async ({
    page,
    request,
    browser,
  }, testInfo) => {
    const fixture = await reviewWorkspace(request, "Request changes E2E");
    const post = await draft(request, fixture, "Holiday hours announcement");
    await sendForReview(request, fixture, [post]);

    const client = await clientPage(browser, testInfo, fixture.client.token);
    await client.goto(`/review?workspace_id=${fixture.workspaceID}`);
    const item = inboxItem(client, "Holiday hours announcement");
    await item.getByLabel("Feedback").fill("Please add the Sunday opening time.");
    await item.getByRole("button", { name: "Request changes", exact: true }).click();
    await expect(client.getByText("Nothing is waiting for your review.")).toBeVisible();
    await client.context().close();

    await authenticatePage(page, fixture.ownerToken);
    await page.goto(`/publications/${post.id}?workspace_id=${fixture.workspaceID}`);
    await expect(page.getByText("Please add the Sunday opening time.")).toBeVisible();
    await expect(page.getByText("Changes requested", { exact: true }).first()).toBeVisible();
  });

  test("approve all skips a post edited after it was sent", async ({
    request,
    browser,
  }, testInfo) => {
    const fixture = await reviewWorkspace(request, "Changed after send E2E");
    const headers = { Authorization: `Bearer ${fixture.ownerToken}` };
    const image = await sharp({
      create: { width: 640, height: 360, channels: 3, background: "#376e63" },
    })
      .png()
      .toBuffer();
    const upload = await request.post("/api/v1/media/upload", {
      headers,
      multipart: {
        workspace_id: fixture.workspaceID,
        alt_text: "Green product shot",
        file: { name: "product.png", mimeType: "image/png", buffer: image },
      },
    });
    expect(upload.ok(), await upload.text()).toBe(true);
    const withImage = await draft(request, fixture, "New product photo", [
      (await upload.json()).id,
    ]);
    const textOnly = await draft(request, fixture, "Opening hours reminder");
    const edited = await draft(request, fixture, "Weekend sale details");
    await sendForReview(request, fixture, [withImage, textOnly, edited]);
    await setReviewOnly(request, fixture);

    const client = await clientPage(browser, testInfo, fixture.client.token);
    await client.goto(`/review?workspace_id=${fixture.workspaceID}`);
    await expect(inboxItem(client, "Weekend sale details")).toBeVisible();
    await expect(inboxItem(client, "New product photo").getByRole("img").first()).toBeVisible();

    // The author edits one post while the client has the inbox open.
    const sent = await (await request.get(`/api/v1/publications/${edited.id}`, { headers })).json();
    const change = await request.put(`/api/v1/publications/${edited.id}`, {
      headers,
      data: { expected_revision: sent.revision, source_text: "Weekend sale details, updated" },
    });
    expect(change.ok(), await change.text()).toBe(true);

    await client.getByRole("button", { name: "Approve all", exact: true }).click();
    const confirm = client.getByRole("dialog", { name: "Approve all" });
    await expect(confirm).toContainText("Approve all 3 posts as they were sent?");
    await confirm.getByRole("button", { name: "Approve all", exact: true }).click();
    const changed = inboxItem(client, "Weekend sale details");
    await expect(changed).toContainText(
      "This post changed after it was sent. It needs to be sent again.",
    );
    await expect(changed.getByRole("button", { name: "Approve this version" })).toHaveCount(0);
    await expect(inboxItem(client, "New product photo")).toHaveCount(0);
    await expect(inboxItem(client, "Opening hours reminder")).toHaveCount(0);

    // A fresh read no longer offers the changed post until it is sent again.
    await client.reload();
    await expect(client.getByText("Nothing is waiting for your review.")).toBeVisible();
    await client.context().close();
  });
});
