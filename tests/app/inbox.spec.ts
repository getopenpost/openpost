import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import {
  authenticatePage,
  createWorkspace,
  registerUser,
  createPublication,
  reloadAfterClosing,
} from "./helpers";
import { openDisabledGrow } from "./find-people-fixture";
import { execute } from "./database";

test("Find people opens the only compatible account when Grow is off", async ({
  page,
  request,
}) => {
  await openDisabledGrow(page, request);
  await page.getByRole("link", { name: "Open account details" }).click();
  await expect(page.getByRole("dialog")).toContainText("garden.bsky.social");
});

test("Inbox refresh recovers offline and ignores errors after leaving Messages", async ({
  page,
  request,
}) => {
  const { token } = await registerUser(request, `refresh-${randomUUID()}@example.com`);
  await createWorkspace(request, token, "Refresh workspace");
  await authenticatePage(page, token);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const pending = Promise.withResolvers<void>();
  await page.route("**/api/v1/messages/refresh", async (route) => {
    await pending.promise;
    await route.abort();
  });
  let offline = true;
  await page.route("**/api/v1/engagement/refresh", (route) => {
    if (!offline) return route.fulfill({ json: { status: "queued", queued: 1, job_ids: [] } });
    offline = false;
    return route.abort();
  });
  await page.goto("/inbox/messages");
  const started = page.waitForRequest("**/api/v1/messages/refresh");
  await page.getByRole("button", { name: "Refresh messages", exact: true }).click();
  await started;
  await page
    .getByTestId("communications-navigation")
    .getByRole("link", { name: "Public", exact: true })
    .click();
  await expect(page.getByRole("button", { name: "Refresh activity", exact: true })).toBeVisible();
  const failed = page.waitForEvent("requestfailed", (req) =>
    req.url().endsWith("/messages/refresh"),
  );
  pending.resolve();
  await failed;
  const refresh = page.getByRole("button", { name: "Refresh activity", exact: true });
  await refresh.click();
  await expect(page.getByText("Couldn’t refresh activity. Try again.")).toBeVisible();
  await refresh.click();
  await expect(page.getByText("Checking for new activity.")).toBeVisible();
  await expect(page.getByText("Couldn’t refresh messages. Try again.")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test.describe("inbox bulk read", () => {
  test("mark all matching read", async ({ page, request }) => {
    const { token } = await registerUser(request, `bulk-read-${randomUUID()}@example.com`);
    const workspace = await createWorkspace(request, token, "Bulk read workspace");
    await authenticatePage(page, token);
    let read = false;
    let attempts = 0;
    const comment = {
      id: randomUUID(),
      workspace_id: workspace.id,
      social_account_id: randomUUID(),
      platform: "bluesky",
      kind: "comment",
      body: "One of 137",
      author_name: "Marta",
      last_seen_at: "2026-10-01T09:00:00Z",
    };
    await page.route("**/api/v1/accounts?**", (route) => route.fulfill({ json: [] }));
    await page.route("**/api/v1/account-features?**", (route) => route.fulfill({ json: [] }));
    await page.route("**/api/v1/engagement?**", (route) =>
      route.fulfill({
        json: { items: read ? [] : [comment], total: read ? 0 : 137, sync_states: [] },
      }),
    );
    await page.route("**/api/v1/engagement/read", async (route) => {
      expect(route.request().postDataJSON()).toMatchObject({
        workspace_id: workspace.id,
        archived: true,
      });
      attempts++;
      if (attempts === 1) return route.fulfill({ status: 503, json: { detail: "Unavailable" } });
      read = true;
      return route.fulfill({ json: { updated_count: 137 } });
    });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/inbox/engagement");
    await page.getByRole("button", { name: "Filters", exact: true }).click();
    await page.getByRole("switch", { name: "Archived", exact: true }).check();
    await page.keyboard.press("Escape");
    const menu = page.getByRole("button", { name: "More actions", exact: true });
    const markAll = page.getByRole("menuitem", { name: "Mark all read", exact: true });
    await menu.focus();
    await page.keyboard.press("Enter");
    await expect(markAll).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByText("OpenPost could not start that action.")).toBeVisible();
    await menu.focus();
    await page.keyboard.press("Enter");
    await expect(markAll).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByText("Marked 137 matching items as read")).toBeVisible();
    await menu.click();
    await expect(page.getByRole("menuitem", { name: /Keyboard shortcuts/ })).toBeVisible();
    await expect(markAll).toHaveCount(0);
    expect(attempts).toBe(2);
    expect(errors).toEqual([]);
  });
});

test("a reply that was not sent keeps its words after a reload", async ({ page, request }) => {
  const { token } = await registerUser(request, `kept-reply-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, token, "Kept replies");
  const account = randomUUID();
  const comment = randomUUID();
  execute(`
    INSERT INTO social_accounts(id,workspace_id,slug,platform,account_id,account_username,access_token_encrypted,is_active) VALUES('${account}','${workspace.id}','${account}','bluesky','did:plc:kept','studio.bsky.social','\\x00',true);
    INSERT INTO account_features(social_account_id,workspace_id,feature,enabled,decided_at) VALUES('${account}','${workspace.id}','engagement',true,CURRENT_TIMESTAMP);
    INSERT INTO engagement_items(id,workspace_id,social_account_id,platform,remote_id,kind,body,author_name,can_reply,last_seen_at) VALUES('${comment}','${workspace.id}','${account}','bluesky','${comment}','comment','Can I reserve the green one?','Clara',true,CURRENT_TIMESTAMP);
  `);
  await authenticatePage(page, token);
  await page.route("**/api/v1/engagement/refresh", (route) =>
    route.fulfill({ json: { status: "queued", queued: 0, job_ids: [] } }),
  );
  await page.route(`**/api/v1/engagement/${comment}/actions`, (route) =>
    route.fulfill({ status: 503, json: { detail: "Unavailable" } }),
  );
  await page.goto("/inbox/engagement");
  const row = page.locator(`[data-inbox-row="${comment}"]`);
  const reply = page
    .locator("[data-inbox-conversation]")
    .getByRole("textbox", { name: "Write a reply…", exact: true });
  await row.click();
  await reply.fill("Yes, it is yours until Friday.");
  await page.getByRole("button", { name: "Send reply", exact: true }).click();
  await expect(row).toContainText("Not sent");
  await page.reload();
  await expect(row).toContainText("Not sent");
  await row.click();
  await expect(reply).toHaveValue("Yes, it is yours until Friday.");
});

test("a reply refused on another computer can be edited or sent again from its conversation", async ({
  page,
  request,
}) => {
  const email = `refused-reply-${randomUUID()}@example.com`;
  const { token } = await registerUser(request, email);
  const workspace = await createWorkspace(request, token, "Refused replies");
  const account = randomUUID();
  const refused = { comment: randomUUID(), job: randomUUID(), text: "Yes, until Friday." };
  const unsure = { comment: randomUUID(), job: randomUUID(), text: "Yes, top rack is fine." };
  const attempt = (
    { comment, job, text }: typeof refused,
    status: string,
    state: string,
    http: number,
  ) => `
    INSERT INTO engagement_items(id,workspace_id,social_account_id,platform,remote_id,kind,body,author_name,can_reply,last_seen_at) VALUES('${comment}','${workspace.id}','${account}','bluesky','${comment}','comment','A question','Clara',true,CURRENT_TIMESTAMP);
    INSERT INTO jobs(id,type,scope_id,payload,status,run_at,attempts,max_attempts,created_at) VALUES('${job}','engagement_action','${workspace.id}','${JSON.stringify({ item_id: comment, action: "reply", message: text, user_id: "u" })}','failed',CURRENT_TIMESTAMP,1,1,CURRENT_TIMESTAMP);
    INSERT INTO provider_write_attempts(id,operation_id,attempt_number,job_id,workspace_id,social_account_id,target_key,provider,operation,payload_fingerprint,status,submission_state,retry_safety,error_http_status,sending_started_at) VALUES('${randomUUID()}','engagement:${job}',1,'${job}','${workspace.id}','${account}','bluesky','bluesky','engagement_reply','sha256:sample','${status}','${state}','never',${http},CURRENT_TIMESTAMP);`;
  execute(`
    INSERT INTO social_accounts(id,workspace_id,slug,platform,account_id,account_username,access_token_encrypted,is_active) VALUES('${account}','${workspace.id}','${account}','bluesky','did:plc:refused','studio.bsky.social','\\x00',true);
    INSERT INTO account_features(social_account_id,workspace_id,feature,enabled,decided_at) VALUES('${account}','${workspace.id}','engagement',true,CURRENT_TIMESTAMP);
    ${attempt(refused, "definite_failure", "rejected", 403)}
    ${attempt(unsure, "ambiguous", "unknown", 0)}
  `);
  await authenticatePage(page, token);
  await page.route("**/api/v1/engagement/refresh", (route) =>
    route.fulfill({ json: { status: "queued", queued: 0, job_ids: [] } }),
  );
  const sent: { message?: string; client_operation_id?: string }[] = [];
  await page.route(`**/api/v1/engagement/${refused.comment}/actions`, (route) => {
    sent.push(route.request().postDataJSON());
    return route.fulfill({ status: 503, json: { detail: "Unavailable" } });
  });
  const reply = page.locator("[data-inbox-reply]");
  const unresolved = page.getByTestId("engagement-unresolved-reply");

  await page.goto(`/inbox/engagement?item=${unsure.comment}`);
  await expect(unresolved).toContainText(unsure.text);
  await expect(unresolved).toContainText("Not confirmed. Check Bluesky before sending again.");
  await expect(unresolved.getByRole("button", { name: "Try again" })).toHaveCount(0);

  await page.goto(`/inbox/engagement?item=${refused.comment}`);
  await expect(unresolved).toContainText(refused.text);
  await expect(unresolved).toContainText("Bluesky refused this reply.");
  await unresolved.getByRole("button", { name: "Try again" }).click();
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0]).toMatchObject({
    message: refused.text,
    client_operation_id: `retry:${refused.job}`,
  });
  await expect(unresolved).toContainText(refused.text);
  await unresolved.getByRole("button", { name: "Edit" }).click();
  await expect(reply).toBeFocused();
  await expect(reply).toHaveValue(refused.text);
  await expect(unresolved).toHaveCount(0);
  await reply.fill("");
  await expect(unresolved).toContainText(refused.text);
  await reply.fill("Something else.");
  await expect(unresolved).toContainText(refused.text);
});

test.describe("inbox mentions and reviews", () => {
  test("native mentions and reviews retain separate subjects, filters and review controls", async ({
    page,
    request,
  }) => {
    test.setTimeout(180_000);
    const email = `activity-${randomUUID()}@example.com`;
    const auth = await registerUser(request, email);
    const workspace = await createWorkspace(request, auth.token, "Account activity");
    const account = randomUUID();
    const blueskyAccount = randomUUID();
    const review = randomUUID();
    const mention = randomUUID();
    const anotherMention = randomUUID();
    const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;
    const subject = JSON.stringify({
      kind: "review",
      remote_id: "accounts/1/locations/2/reviews/3",
      review: {
        anonymous: true,
        stars: 5,
        owner_reply: { text: "Thanks for your feedback", state: "PENDING" },
      },
    });
    execute(`
      INSERT INTO social_accounts(id,workspace_id,slug,platform,account_id,account_username,access_token_encrypted,granted_scopes,is_active) VALUES(${quote(account)},${quote(workspace.id)},${quote(account)},'googlebusiness','accounts/1/locations/2','Sample business','\\x00','https://www.googleapis.com/auth/business.manage',true);
      INSERT INTO social_accounts(id,workspace_id,slug,platform,account_id,account_username,access_token_encrypted,is_active) VALUES(${quote(blueskyAccount)},${quote(workspace.id)},${quote(blueskyAccount)},'bluesky','did:plc:sample','sample.bsky.social','\\x00',true);
      INSERT INTO account_features(social_account_id,workspace_id,feature,enabled,decided_at) VALUES(${quote(account)},${quote(workspace.id)},'engagement',true,CURRENT_TIMESTAMP);
      INSERT INTO engagement_items(id,workspace_id,social_account_id,platform,remote_id,kind,subject_json,body,can_reply,last_seen_at) VALUES(${quote(review)},${quote(workspace.id)},${quote(account)},'googlebusiness','accounts/1/locations/2/reviews/3','review',${quote(subject)},'',true,CURRENT_TIMESTAMP);
      ${[mention, anotherMention].map((id, index) => `INSERT INTO engagement_items(id,workspace_id,social_account_id,platform,remote_id,kind,subject_json,body,author_name,can_reply,last_seen_at) VALUES(${quote(id)},${quote(workspace.id)},${quote(blueskyAccount)},'bluesky',${quote(id)},'mention',${quote(JSON.stringify({ kind: "post", remote_id: id }))},${quote(`Native mention ${index + 1}`)},'Alice',true,CURRENT_TIMESTAMP);`).join("\n")}
      INSERT INTO user_notifications (id,user_id,workspace_id,type,title,body,payload_json,created_at)
      SELECT gen_random_uuid(),users.id,${quote(workspace.id)},'new_engagement','New activity','',jsonb_build_object('engagement_id',activity.id),now()
      FROM users CROSS JOIN (VALUES (${quote(review)}),(${quote(mention)})) AS activity(id) WHERE email=${quote(email)};
    `);
    await authenticatePage(page, auth.token);
    const errors: string[] = [];
    page.on("pageerror", (error) => {
      // Reloads abort in-flight route imports, and the app bounds its own chunk
      // recovery; the rendered page is the evidence that it succeeded.
      if (error.message.includes("Failed to fetch dynamically imported module")) return;
      errors.push(error.message);
    });
    // Collection and provider writes are separate from these stored-reader checks.
    await page.route("**/api/v1/engagement/refresh", (route) =>
      route.fulfill({ json: { status: "queued", queued: 0, job_ids: [] } }),
    );
    // The test server has no Google credentials, so it cannot call this account supported.
    await page.route("**/api/v1/account-features?**", async (route) => {
      const response = await route.fetch();
      const features = (await response.json()) as { social_account_id: string; feature: string }[];
      return route.fulfill({
        response,
        json: features.map((feature) =>
          feature.social_account_id === account && feature.feature === "engagement"
            ? { ...feature, supported: true, effective_enabled: true }
            : feature,
        ),
      });
    });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/inbox/engagement");
    await page.reload();
    const reviewRow = page.locator(`[data-inbox-row="${review}"]`);
    const mentionRow = page.locator(`[data-inbox-row="${mention}"]`);
    const conversation = page.locator("[data-inbox-conversation]");
    const bell = page.getByTestId("app-sidebar").getByTestId("sidebar-notifications");
    await expect(bell).toHaveAccessibleName("Notifications, 2 unread");
    await reviewRow.click();
    await expect(conversation.getByRole("heading", { name: "Anonymous reviewer" })).toBeVisible();
    await expect(conversation.getByText("Rating without written feedback")).toBeVisible();
    await expect(conversation.getByRole("img", { name: "Rating: 5/5" })).toBeVisible();
    await expect(conversation.getByText("Google moderation: Pending review")).toBeVisible();
    const navigation = page.getByTestId("communications-navigation");
    const mentions = navigation.getByRole("link", { name: "Mentions", exact: true });
    await mentions.click();
    await expect(mentions).toHaveAttribute("aria-current", "page");
    await expect(reviewRow).toHaveCount(0);
    await expect(mentionRow).toBeVisible();
    await expect(page.locator(`[data-inbox-row="${anotherMention}"]`)).toBeVisible();
    await navigation.getByRole("link", { name: "Reviews", exact: true }).click();
    await expect(mentionRow).toHaveCount(0);
    await expect(reviewRow).toBeVisible();
    const text = conversation.getByRole("textbox", { name: "Write a reply…", exact: true });
    await text.fill("🚀".repeat(1025));
    await expect(
      conversation.getByRole("button", { name: "Send reply", exact: true }),
    ).toBeDisabled();
    await expect(conversation.getByText("4100/4096 UTF-8 bytes")).toBeVisible();
    await text.fill("Thanks 日本語");
    await expect(
      conversation.getByRole("button", { name: "Send reply", exact: true }),
    ).toBeEnabled();
    // The fixture has an owner reply, so removal may target only that reply.
    await conversation.getByRole("button", { name: "More actions for Anonymous reviewer" }).click();
    const menu = page.getByRole("menu");
    await expect(
      menu.getByRole("menuitem", { name: "Remove your reply", exact: true }),
    ).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: /^Delete/ })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "More actions", exact: true }).click();
    await page.getByRole("menuitem", { name: "Mark all read", exact: true }).click();
    await expect(page.getByText("Marked 1 matching item as read")).toBeVisible();
    await expect(bell).toHaveAccessibleName("Notifications, 1 unread");
    const stored = await request.get(`/api/v1/engagement?workspace_id=${workspace.id}`, {
      headers: { Authorization: `Bearer ${auth.token}` },
    });
    expect(stored.ok()).toBe(true);
    const data = await stored.json();
    expect(data.items.find((item: { id: string }) => item.id === review).read_at).toBeTruthy();
    expect(data.items.find((item: { id: string }) => item.id === mention).read_at).toBeUndefined();
    expect(errors).toEqual([]);
  });
});

test.describe("inbox Meta recovery", () => {
  test("persisted Meta permission outcomes offer account recovery and disappear after recovery", async ({
    page,
    request,
  }) => {
    const auth = await registerUser(request, `meta-collection-${randomUUID()}@example.com`);
    const workspace = await createWorkspace(request, auth.token, "Meta collection recovery");
    const post = await createPublication(
      request,
      auth.token,
      workspace.id,
      "Audit collection only",
    );
    const accounts = ["facebook", "instagram", "threads"].map((platform) => ({
      platform,
      id: randomUUID(),
      rendition: randomUUID(),
      state: randomUUID(),
    }));
    const sql = execute;
    sql(
      accounts
        .map(
          (
            a,
          ) => `INSERT INTO social_accounts(id,workspace_id,slug,platform,account_id,account_username,access_token_encrypted,is_active) VALUES('${a.id}','${workspace.id}','audit-${a.id}','${a.platform}','${a.id}','Audit ${a.platform}','\\x00',true);
   INSERT INTO account_features(social_account_id,workspace_id,feature,enabled,decided_at) VALUES('${a.id}','${workspace.id}','engagement',true,CURRENT_TIMESTAMP);
   INSERT INTO renditions(id,publication_id,social_account_id,target_key,platform,profile,status) VALUES('${a.rendition}','${post.id}','${a.id}','post','${a.platform}','short_text','published');
   INSERT INTO engagement_sync_states(id,workspace_id,rendition_id,social_account_id,platform,status,error_code,error_message,next_sync_at) VALUES('${a.state}','${workspace.id}','${a.rendition}','${a.id}','${a.platform}','permission_required','meta:permission:200','Reconnect this account to resume engagement collection.','2030-01-01 00:00:00+00:00');`,
        )
        .join("\n"),
    );
    await authenticatePage(page, auth.token);
    await page.goto("/inbox/engagement");
    const writes: string[] = [];
    page.on("request", (req) => {
      if (
        req.url().includes("/api/v1/") &&
        !["GET", "HEAD"].includes(req.method()) &&
        new URL(req.url()).pathname !== "/api/v1/inbox/activity"
      )
        writes.push(req.method() + " " + new URL(req.url()).pathname);
    });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/inbox/engagement");
    await page.reload();
    const trigger = page.getByRole("button", { name: "Collection issues (3)", exact: true });
    await trigger.focus();
    await trigger.press("Enter");
    const popup = page.locator('[data-slot="popover-content"]');
    const links = popup.getByRole("link", { name: "Reconnect account", exact: true });
    await expect(links).toHaveCount(3);
    await expect(popup.getByRole("button", { name: "Refresh activity", exact: true })).toHaveCount(
      0,
    );
    await expect(popup.getByText("We’ll check 1 post again.", { exact: true })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
    // This checks presentation of the recovered read model; the public HTTP/job
    // regression independently proves the service clears these fields.
    sql(
      `UPDATE engagement_sync_states SET status='ok',error_code='',error_message='',last_success_at=CURRENT_TIMESTAMP WHERE workspace_id='${workspace.id}'`,
    );
    await page.reload();
    await expect(page.getByRole("button", { name: /Collection issues/ })).toHaveCount(0);
    expect(writes).toEqual([]);
  });
});

test("finishing a conversation again right after an undo keeps it gone and the keyboard in the list", async ({
  page,
  request,
}) => {
  const auth = await registerUser(request, `undo-race-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, auth.token, "Undo workspace");
  const account = randomUUID();
  const first = randomUUID();
  const second = randomUUID();
  execute(`
    INSERT INTO social_accounts(id,workspace_id,slug,platform,account_id,account_username,access_token_encrypted,is_active) VALUES('${account}','${workspace.id}','${account}','bluesky','did:plc:undo','undo.bsky.social','\\x00',true);
    INSERT INTO account_features(social_account_id,workspace_id,feature,enabled,decided_at) VALUES('${account}','${workspace.id}','engagement',true,CURRENT_TIMESTAMP);
    INSERT INTO engagement_items(id,workspace_id,social_account_id,platform,remote_id,kind,body,author_name,can_reply,last_seen_at) VALUES
      ('${first}','${workspace.id}','${account}','bluesky','${first}','comment','Does this work with Threads too?','Marta',true,CURRENT_TIMESTAMP),
      ('${second}','${workspace.id}','${account}','bluesky','${second}','comment','Love this launch','Jo',true,CURRENT_TIMESTAMP);
  `);
  await authenticatePage(page, auth.token);
  await page.route("**/api/v1/engagement/refresh", (route) =>
    route.fulfill({ json: { status: "queued", queued: 0, job_ids: [] } }),
  );
  // Done, undo, done: the last one stays unanswered while the undo before it settles.
  let sent = 0;
  let answerLast = () => {};
  const held = new Promise<void>((resolve) => (answerLast = resolve));
  await page.route("**/api/v1/engagement/state", async (route) => {
    sent += 1;
    if (sent === 3) await held;
    await route.continue();
  });
  await page.goto("/inbox/engagement");
  const firstRow = page.locator(`[data-inbox-row="${first}"]`);
  const secondRow = page.locator(`[data-inbox-row="${second}"]`);
  await firstRow.click();
  await page.keyboard.press("e");
  await expect(secondRow).toBeFocused();
  await page.keyboard.press("u");
  await expect(firstRow).toBeFocused();
  // A list that is read again can drop the row that held the keyboard.
  await firstRow.evaluate((row) => row.blur());
  await page.keyboard.press("e");
  await expect(secondRow).toBeFocused();
  await expect.poll(() => sent).toBe(3);
  await expect(firstRow).toHaveCount(0);
  answerLast();
  await expect(firstRow).toHaveCount(0);
  await expect(secondRow).toBeFocused();
});

test("Inbox follow-up flag survives a reload and clears from the follow-up view", async ({
  page,
  request,
}) => {
  const email = `follow-up-${randomUUID()}@example.com`;
  const auth = await registerUser(request, email);
  const workspace = await createWorkspace(request, auth.token, "Follow-up workspace");
  const account = randomUUID();
  const question = randomUUID();
  const praise = randomUUID();
  execute(`
    INSERT INTO social_accounts(id,workspace_id,slug,platform,account_id,account_username,access_token_encrypted,is_active) VALUES('${account}','${workspace.id}','${account}','bluesky','did:plc:follow','follow.bsky.social','\\x00',true);
    INSERT INTO account_features(social_account_id,workspace_id,feature,enabled,decided_at) VALUES('${account}','${workspace.id}','engagement',true,CURRENT_TIMESTAMP);
    INSERT INTO engagement_items(id,workspace_id,social_account_id,platform,remote_id,kind,body,author_name,can_reply,last_seen_at) VALUES
      ('${question}','${workspace.id}','${account}','bluesky','${question}','comment','Does this work with Threads too?','Marta',true,CURRENT_TIMESTAMP),
      ('${praise}','${workspace.id}','${account}','bluesky','${praise}','comment','Love this launch','Jo',true,CURRENT_TIMESTAMP);
  `);
  await authenticatePage(page, auth.token);
  await page.route("**/api/v1/engagement/refresh", (route) =>
    route.fulfill({ json: { status: "queued", queued: 0, job_ids: [] } }),
  );
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/inbox/engagement");
  const martaRow = page.locator(`[data-inbox-row="${question}"]`);
  const joRow = page.locator(`[data-inbox-row="${praise}"]`);
  const conversation = page.locator("[data-inbox-conversation]");
  await expect(martaRow).toContainText("Does this work with Threads too?");

  // Flag Marta's question while reading it; finishing it does not clear the flag.
  await martaRow.click();
  await expect(conversation.getByRole("heading", { name: "Marta" })).toBeVisible();
  await conversation.getByRole("button", { name: "Flag for follow-up", exact: true }).click();
  await expect(page.getByText("Flagged for follow-up.")).toBeVisible();
  // Done takes it out of the queue, and the next conversation is there with the keyboard on it.
  await conversation.getByRole("button", { name: "Done", exact: true }).click();
  await expect(martaRow).toHaveCount(0);
  await expect(conversation.getByRole("heading", { name: "Jo" })).toBeVisible();
  await expect(joRow).toBeFocused();
  // Undo brings the conversation back and returns the keyboard to it.
  await page.keyboard.press("u");
  await expect(martaRow).toHaveAttribute("data-unread", "true");
  await expect(martaRow).toBeFocused();
  await expect(conversation.getByRole("heading", { name: "Marta" })).toBeVisible();
  const saved = page.waitForResponse(
    (response) => response.url().endsWith("/engagement/state") && response.ok(),
  );
  await page.keyboard.press("e");
  await expect(joRow).toBeFocused();
  await saved;

  const followUps = page.getByTestId("inbox-follow-up-filter");
  await followUps.click();
  await expect(followUps).toHaveAttribute("aria-pressed", "true");
  await expect(followUps).toBeFocused();
  await expect(page).toHaveURL(/view=follow-up/);
  await page.reload();
  await expect(page.getByTestId("inbox-follow-up-filter")).toHaveAttribute("aria-pressed", "true");
  await expect(martaRow).toBeVisible();
  await expect(martaRow.getByTestId("engagement-follow-up-badge")).toBeAttached();
  await expect(joRow).toHaveCount(0);

  // On a phone the conversation covers the list, and Back returns to it.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/inbox/engagement?view=follow-up");
  await martaRow.click();
  await expect(page).toHaveURL(new RegExp(`item=${question}`));
  const author = conversation.getByRole("heading", { name: "Marta" });
  await expect(author).toBeVisible();
  expect(await author.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.goBack();
  await expect(conversation).toHaveCount(0);
  await expect(page).toHaveURL(/view=follow-up/);
  await martaRow.click();
  await conversation.getByRole("button", { name: "More actions for Marta" }).click();
  await page.getByRole("menuitem", { name: "Clear follow-up", exact: true }).click();
  await expect(martaRow).toHaveCount(0);
  await expect(page.getByText("Nothing to follow up")).toBeVisible();
  await reloadAfterClosing(page);
  await expect(page.getByText("Nothing to follow up")).toBeVisible();

  // Clearing the flag keeps the read state.
  await page.getByRole("button", { name: "Show all comments", exact: true }).click();
  await expect(page).not.toHaveURL(/view=follow-up/);
  await expect(martaRow).toHaveAttribute("data-unread", "false");
  await martaRow.click();
  await conversation.getByRole("button", { name: "Mark as unread", exact: true }).click();
  await expect(martaRow).toHaveAttribute("data-unread", "true");
  await page.reload();
  await expect(martaRow).toHaveAttribute("data-unread", "true");
});
