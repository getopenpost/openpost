import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { expect, test, type Page, type APIRequestContext } from "@playwright/test";
import { execute } from "../app/database";
import { installLocalVideoWorkspace } from "../app/product-capture-fixtures";
import { workspaceDemo, scheduleDemo } from "./workspace-schedule";
import { historyDemo, securityDemo } from "./history-security";
import { mentionDemo, exportDemo } from "./mention-export";
import { analyticsShare } from "./analytics-share";
import { analyticsDaily } from "./analytics-daily";
import { openClientLinks, seedConnectedAccount } from "../app/connection-link-fixture";
import { openDisabledGrow } from "../app/find-people-fixture";
import { repeatPostDemo } from "./repeat-post";
import {
  addWorkspaceMember,
  authenticatePage,
  createPublication,
  createWorkspace,
  openComposerPlatformSettings,
  registerUser,
} from "../app/helpers";

const directory = "tmp/changelog";
const viewport = { width: 800, height: 720 };
test.skip(process.env.OPENPOST_CAPTURE_CHANGELOG !== "1", "Run bun run capture:changelog.");
test.use({
  viewport,
  deviceScaleFactor: 1,
  serviceWorkers: "block",
  trace: "off",
  actionTimeout: 8000,
});
test.setTimeout(90000);

test("post-history", async ({ page, request }) => historyDemo(page, request, record));
test("security-settings", async ({ page, request }) => securityDemo(page, request, record));
test("create-workspace", async ({ page, request }) => workspaceDemo(page, request, record));
test("schedule-shortcuts", async ({ page, request }) => scheduleDemo(page, request, record));
test("saved-mentions", async ({ page, request }) => mentionDemo(page, request, record));
test("analytics-export", async ({ page, request }) => exportDemo(page, request, record));

test("video-project-access", async ({ page, request }) => {
  const { token } = await registerUser(request, "video@studio.example");
  await createWorkspace(request, token, "Acorn Studio");
  await authenticatePage(page, token);
  await installLocalVideoWorkspace(page, "");
  await page.route(/\/api\/v1\/app\/bootstrap/, async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    for (const workspace of body.workspaces) workspace.plan_required = true;
    await route.fulfill({ response, json: body });
  });
  await page.goto("/video-editor");
  const preset = page.getByRole("button", { name: /Reels and Shorts/ }).first();
  await expect(preset).toBeInViewport();
  await record(page, async () => {
    await preset.hover();
    await page.waitForTimeout(500);
    await preset.click();
    const dialog = page.getByRole("dialog", { name: "New video" });
    await expect(dialog.getByRole("link", { name: "Choose a plan" })).toBeVisible();
    const name = dialog.getByRole("textbox", { name: "Project name" });
    await name.selectText();
    await name.pressSequentially("Launch day", { delay: 75 });
    const folder = dialog.getByRole("button", { name: "Choose folder" });
    await folder.hover();
    await page.waitForTimeout(1200);
    await folder.click();
    const create = dialog.getByRole("button", { name: "Create", exact: true });
    await create.hover();
    await page.waitForTimeout(650);
    await create.click();
    await expect(page.locator("[data-document-menu]")).toHaveAccessibleName(
      "Project menu: Launch day",
    );
  });
  await expect(page).toHaveURL(/\/video-editor\/[0-9a-f-]+$/u);
});

test("whats-new-demos", async ({ page, request }) => {
  const { token } = await registerUser(request, "alex@studio.example");
  await createWorkspace(request, token, "Acorn Studio");
  await authenticatePage(page, token);
  // Show the Telegram walkthrough from the shipped release using only local media.
  await page.route("https://openpo.st/changelog-clips/*.mp4", (route) =>
    route.fulfill({ path: "apps/marketing/static/changelog-clips/telegram-connection.mp4" }),
  );
  await page.route(
    (url) => url.pathname === "/publications",
    async (route) => {
      const response = await route.fetch();
      const body = (await response.text()).replace(
        /<meta name="openpost-version" content="[^"]*">/,
        '<meta name="openpost-version" content="v9.22.0">',
      );
      await route.fulfill({ response, body });
    },
  );
  await page.goto("/publications");
  await page.getByRole("button", { name: /What’s new/ }).click();
  const dialog = page.getByRole("dialog", { name: "What’s new" });
  const play = dialog.getByRole("button", { name: "Play demo" });
  await expect(play).toBeVisible();
  await record(page, async () => {
    await play.click();
    const clip = dialog.locator("video");
    await expect(clip).toHaveAttribute("src", /telegram-connection\.mp4$/);
    await expect.poll(() => clip.evaluate((v) => v.currentTime)).toBeGreaterThan(0);
    await page.mouse.move(72, 580);
    await page.waitForTimeout(4200);
    await dialog.getByRole("button", { name: "Hide demo" }).click();
  });
  await expect(dialog.locator("video")).toHaveCount(0);
});

test("instagram-login-setup", async ({ page, request }) => {
  const email = "ines@studio.example";
  const { token } = await registerUser(request, email);
  execute(`UPDATE users SET is_admin = TRUE WHERE email = '${email}'`);
  await createWorkspace(request, token, "Acorn Studio");
  await authenticatePage(page, token);
  await page.route("/api/v1/admin/provider-apps", (route) => route.fulfill({ json: [] }));
  await page.goto("/settings?tab=configuration&section=provider-apps");
  const provider = page.locator("#provider-app-provider");
  await page
    .getByRole("heading", { name: "Provider apps", exact: true })
    .evaluate((el) => el.scrollIntoView({ block: "start" }));
  await expect(provider).toBeInViewport();
  await record(page, async () => {
    await provider.click();
    const instagram = page.getByRole("option", { name: "Instagram (Facebook Login)" });
    await instagram.hover();
    await page.waitForTimeout(600);
    await instagram.click();
    const config = page.locator("#provider-app-config-id");
    await config.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "smooth" }));
    await page.waitForTimeout(650);
    await page
      .locator("#provider-app-client-id")
      .pressSequentially("123456789012345", { delay: 70 });
    await page.locator("#provider-app-secret").fill("demo-only");
    await page.waitForTimeout(450);
    await config.click();
    await page.waitForTimeout(550);
    await config.fill("987654321098765");
    await expect(config).toHaveValue("987654321098765");
  });
});

test("analytics-share", async ({ page, request }) => analyticsShare(page, request, record));
test("youtube-channel-daily-analytics", async ({ page, request }) =>
  analyticsDaily(page, request, record));
test("repeat-post", async ({ page, request }) => repeatPostDemo(page, request, record));

async function openStudioPage(page: Page, request: APIRequestContext, path: string) {
  const { token } = await registerUser(request, test.info().title + "@studio.example");
  await createWorkspace(request, token, "Acorn Studio");
  await authenticatePage(page, token);
  await page.goto(path);
  if (path !== "/themes") {
    await page.getByRole("button", { name: "Toggle sidebar", exact: true }).press("Enter");
  }
}

function studioAccount(workspace: string, network: string, username: string) {
  const id = randomUUID();
  execute(
    `INSERT INTO social_accounts (id,workspace_id,slug,platform,account_id,account_username,access_token_encrypted,is_active) VALUES ('${id}','${workspace}','studio-${network}','${network}','${id}','${username}','\\x00',true)`,
  );
  return id;
}

async function studioComposer(page: Page, request: APIRequestContext) {
  const { token } = await registerUser(request, test.info().title + "@studio.example");
  const ws = await createWorkspace(request, token, "Acorn Studio");
  studioAccount(ws.id, "x", "acornprints");
  studioAccount(ws.id, "linkedin", "Acorn Studio");
  studioAccount(ws.id, "mastodon", "acorn@mastodon.social");
  await authenticatePage(page, token);
  await page.goto("/");
  await page.getByRole("button", { name: "Toggle sidebar", exact: true }).press("Enter");
  await page
    .getByRole("textbox", { name: "Post text", exact: true })
    .fill("Which print should we make next?");
}

test("group-accounts", async ({ page, request }) => {
  await studioComposer(page, request);
  await page.getByTestId("composer-account-control").click();
  await page.getByRole("button", { name: "Manage Social Sets", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Manage Social Sets", exact: true });
  const name = dialog.getByRole("textbox", { name: "Set name", exact: true });
  await name.focus();
  await record(page, async () => {
    await name.pressSequentially("New collections", { delay: 85 });
    await dialog.getByRole("checkbox", { name: /mastodon/i }).click();
    await page.waitForTimeout(600);
    await dialog.getByRole("button", { name: /Default format: @?acornprints/ }).click();
    await page.waitForTimeout(850);
    await page.getByRole("option", { name: "X post", exact: true }).click();
    await expect(dialog.getByRole("button", { name: "Default format: @acornprints" })).toHaveText(
      "X post",
    );
    await page.waitForTimeout(400);
  });
});

test("poll-options", async ({ page, request }) => {
  await studioComposer(page, request);
  await page.getByRole("button", { name: "Add poll", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Add poll", exact: true });
  const use = dialog.getByRole("button", { name: "Use post text as the question" });
  await expect(use).toBeVisible();
  await record(page, async () => {
    await use.click();
    await dialog
      .getByLabel("Option 1", { exact: true })
      .pressSequentially("Coastal paths", { delay: 75 });
    await dialog
      .getByLabel("Option 2", { exact: true })
      .pressSequentially("Wild gardens", { delay: 75 });
    await dialog.getByRole("button", { name: "Add option", exact: true }).click();
    await expect(dialog.getByLabel("Option 3", { exact: true })).toBeFocused();
    await page.keyboard.type("Night skies", { delay: 70 });
  });
});

async function studioDrafts(request: APIRequestContext) {
  const email = test.info().title + "@studio.example";
  const { token } = await registerUser(request, email);
  execute(`UPDATE users SET display_name='Maya' WHERE email='${email}'`);
  const ws = await createWorkspace(request, token, "Acorn Studio");
  const account = studioAccount(ws.id, "bluesky", "acorn.bsky.social");
  const posts = [];
  for (const [title, copy] of [
    ["Open studio", "Meet the artists behind our new coastal prints this Saturday."],
    ["Spring market dates", "We’ll be at the spring market on 8 and 9 May. Find us at stand 12."],
    [
      "Signed prints",
      "Friday is the last day to reserve a signed print from our spring collection.",
    ],
  ])
    posts.push({
      ...(await createPublication(request, token, ws.id, copy, {
        title,
        social_account_ids: [account],
      })),
      title,
    });
  return { token, workspace: ws.id, posts };
}

async function selectDrafts(page: Page, token: string, workspace: string) {
  await authenticatePage(page, token);
  await page.goto("/publications?tab=drafts&workspace_id=" + workspace);
  await page.getByRole("button", { name: "Toggle sidebar", exact: true }).press("Enter");
  await page.getByRole("button", { name: "Select drafts", exact: true }).click();
  const boxes = page.getByRole("checkbox", { name: "Select post", exact: true });
  await expect(boxes).toHaveCount(3);
  for (const box of await boxes.all()) await box.check();
}

test("batch-delete-drafts", async ({ page, request }) => {
  const { token, workspace } = await studioDrafts(request);
  await authenticatePage(page, token);
  await page.goto("/publications?tab=drafts&workspace_id=" + workspace);
  await page.getByRole("button", { name: "Toggle sidebar", exact: true }).press("Enter");
  const select = page.getByRole("button", { name: "Select drafts", exact: true });
  await expect(select).toBeVisible();
  await record(page, async () => {
    await select.click();
    await page.waitForTimeout(600);
    await page.getByRole("button", { name: "Select all", exact: true }).click();
    await page.waitForTimeout(650);
    await page.getByRole("checkbox", { name: "Select post" }).first().uncheck();
    await page.waitForTimeout(650);
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Delete 2 drafts?" });
    await expect(dialog).toBeVisible();
    await page.waitForTimeout(1200);
    await dialog.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(select).toBeVisible();
  });
  await expect(page.locator("[data-post-id]")).toHaveCount(1);
});

test("send-drafts", async ({ page, request }) => {
  const { token, workspace } = await studioDrafts(request);
  await addWorkspaceMember(request, token, workspace, "olivia@studio.example", "approver");
  await selectDrafts(page, token, workspace);
  await page.getByRole("button", { name: "Send to client", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Send to client" });
  await expect(dialog.getByRole("button", { name: "Send 3 posts" })).toBeEnabled();
  await record(page, async () => {
    await dialog.getByRole("button", { name: "Remove Signed prints" }).click();
    await page.waitForTimeout(700);
    await dialog
      .getByLabel("Note to the client")
      .pressSequentially("Can you check the dates?", { delay: 85 });
    await expect(dialog.getByRole("button", { name: "Send 2 posts" })).toBeEnabled();
  });
});

test("review-feedback", async ({ page, request }) => {
  const { token, workspace, posts } = await studioDrafts(request);
  const recipient = await addWorkspaceMember(
    request,
    token,
    workspace,
    "alex@studio.example",
    "approver",
  );
  const result = await request.post("/api/v1/publication-reviews", {
    headers: { Authorization: "Bearer " + token },
    data: {
      workspace_id: workspace,
      reviewer_id: recipient.userID,
      note: "Please check the details.",
      publications: posts.map((post) => ({ id: post.id, expected_revision: post.revision })),
    },
  });
  expect(result.ok()).toBe(true);
  await authenticatePage(page, recipient.token);
  await page.goto("/review?workspace_id=" + workspace);
  await page.getByRole("button", { name: "Toggle sidebar", exact: true }).press("Enter");
  const ask = page.getByRole("button", { name: "Ask for a change", exact: true }).first();
  await expect(ask).toBeVisible();
  await record(page, async () => {
    await ask.click();
    await page
      .getByRole("textbox", { name: "What would you like to change?" })
      .pressSequentially("Can we add a link to the shop?", { delay: 85 });
    const changes = page.getByRole("button", { name: "Send", exact: true }).first();
    await expect(changes).toBeEnabled();
    await changes.hover();
    await page.waitForTimeout(650);
  });
});

test("plan-my-week", async ({ page, request }) => {
  const { token, workspace } = await studioDrafts(request);
  // Sample accounts have no provider credentials. Only the check before scheduling is simulated.
  await page.route("**/api/v1/publications/batch-schedule/preview", async (route) => {
    const response = await route.fetch();
    const preview = await response.json();
    for (const item of preview.items) delete item.error;
    await route.fulfill({ response, json: preview });
  });
  await authenticatePage(page, token);
  await page.goto("/calendar?workspace_id=" + workspace);
  const start = page.getByRole("button", { name: "Plan my week", exact: true });
  await expect(start).toBeEnabled();
  const bar = page.getByTestId("plan-bar");
  await record(page, async () => {
    await page.waitForTimeout(500);
    await start.click();
    await expect(bar).toContainText("3 posts on 3 days");
    await page.waitForTimeout(1600);
    await bar.getByRole("button", { name: "Shuffle", exact: true }).click();
    await page.waitForTimeout(1600);
    await bar.getByRole("button", { name: "Schedule 3 posts", exact: true }).hover();
    await page.waitForTimeout(700);
  });
});

test("workflow-connection", async ({ page, request }) => {
  await openStudioPage(page, request, "/workflows/connections");
  await page.getByRole("button", { name: "Add connection", exact: true }).click();
  const name = page.getByLabel("Connection name", { exact: true });
  await name.focus();
  await record(page, async () => {
    await name.pressSequentially("Studio releases", { delay: 70 });
    await page.getByLabel("Authentication", { exact: true }).click();
    await page.waitForTimeout(800);
    await page.getByRole("option", { name: "Bearer token", exact: true }).click();
    await page
      .getByLabel("Allowed host", { exact: true })
      .pressSequentially("api.studio.example", { delay: 70 });
  });
});

test("invite-role", async ({ page, request }) => {
  await openStudioPage(page, request, "/settings?tab=members");
  const email = page.getByTestId("team-invite-email");
  await email.focus();
  await record(page, async () => {
    await email.pressSequentially("mira@studio.example", { delay: 75 });
    await page.locator("#team-invite-role").click();
    await page.waitForTimeout(1250);
    await page.getByRole("option", { name: /^Approver/ }).click();
    await expect(page.locator("#invite-role-help")).toContainText("Cannot publish posts");
    await page.waitForTimeout(650);
  });
});

test("pause-emails", async ({ page, request }) => {
  await openStudioPage(page, request, "/settings?tab=notifications");
  const pause = page.getByRole("button", { name: "Pause emails", exact: true });
  await expect(pause).toBeEnabled();
  await pause.evaluate((button) => button.scrollIntoView({ block: "center" }));
  await record(page, async () => {
    await page.locator("#notification-mute-scope").click();
    await page.waitForTimeout(850);
    await page.getByRole("option", { name: "Acorn Studio only" }).click();
    await page.locator("#notification-mute-duration").click();
    await page.waitForTimeout(850);
    await page.getByRole("option", { name: "24 hours" }).click();
    await page.waitForTimeout(800);
    await pause.click();
    await expect(page.getByRole("list", { name: "Paused emails" })).toContainText("Acorn Studio");
  });
});

test("command-search", async ({ page, request }) => {
  await openStudioPage(page, request, "/publications");
  // Playwright’s desktop profile can advertise a different platform than the host.
  const shortcut = await page
    .getByTestId("sidebar-command-palette")
    .getAttribute("aria-keyshortcuts");
  await page.keyboard.press(shortcut === "Meta+K" ? "Meta+KeyK" : "Control+KeyK");
  const input = page.getByTestId("command-palette-input");
  await expect(input).toBeFocused();
  await record(page, async () => {
    await page.waitForTimeout(550);
    await input.pressSequentially("calendar", { delay: 135 });
    await page.waitForTimeout(1250);
    await input.press("Enter");
    await page.waitForURL(/\/calendar/);
  });
});

test("rename-tag", async ({ page, request }) => {
  await openStudioPage(page, request, "/media");
  await page.getByRole("button", { name: "Tags", exact: true }).click();
  await page.getByRole("menuitem", { name: "Manage tags" }).click();
  const dialog = page.getByRole("dialog", { name: "Manage tags" });
  const create = dialog.getByRole("textbox", { name: "New tag" });
  await create.fill("Events");
  await create.press("Enter");
  const rename = dialog.getByRole("button", { name: "Rename Events" });
  await expect(rename).toBeVisible();
  await record(page, async () => {
    await create.pressSequentially("Press", { delay: 120 });
    await rename.click();
    const name = dialog.getByRole("textbox", { name: "Rename tag" });
    await name.selectText();
    await name.pressSequentially("Events in May", { delay: 85 });
    await page.waitForTimeout(800);
    await name.press("Enter");
    await expect(dialog.getByText("Events in May", { exact: true })).toBeVisible();
    await expect(create).toHaveValue("Press");
    await page.waitForTimeout(650);
  });
});

async function openFounderDemo(
  page: Page,
  request: APIRequestContext,
  { greeting, reply }: { greeting?: string; reply?: string },
) {
  const { token } = await registerUser(
    request,
    greeting ? "cora@studio.example" : "maya@studio.example",
  );
  await createWorkspace(request, token, "Acorn Studio");
  await authenticatePage(page, token);
  await page.route("/publications", async (route) => {
    const response = await route.fetch();
    const html = await response.text();
    await route.fulfill({
      response,
      body: html.replace("<head>", '<head><meta name="openpost-edition" content="cloud">'),
    });
  });
  await page.route("/api/v1/feedback/config", async (route) => {
    const config = await route.fetch();
    await route.fulfill({
      json: {
        ...(await config.json()),
        conversation_enabled: true,
        conversation_recipient: "Rodrigo on Discord",
      },
    });
  });
  const messages: unknown[] = [];
  function add(text: string, from_founder: boolean) {
    messages.push({
      id: String(messages.length + 1),
      text,
      from_founder,
      created_at: new Date().toISOString(),
      status: "sent",
      has_screenshot: false,
      has_diagnostics: false,
    });
  }
  if (greeting) add(greeting, true);
  let unread = !!greeting;
  await page.route("/api/v1/feedback/conversation/unread", (route) =>
    route.fulfill({ json: { unread } }),
  );
  await page.route("/api/v1/feedback/conversation/read", (route) => {
    unread = false;
    return route.fulfill({ status: 204 });
  });
  await page.route("/api/v1/feedback/conversation", async (route) => {
    if (route.request().method() === "GET") {
      await route.fulfill({ json: { messages, has_older: false } });
      return;
    }
    add(route.request().postDataJSON().message, false);
    if (reply) add(reply, true);
    await route.fulfill({ status: 204 });
  });
  await page.goto("/publications");
}

test("message-founder", async ({ page, request }) => {
  const reply = "Yes! Open the scheduled post, choose Edit and save your changes.";
  await openFounderDemo(page, request, { reply });
  const open = page.getByRole("button", { name: "Message Rodrigo" });
  await expect(open).toBeInViewport();
  await record(page, async () => {
    await open.hover();
    await page.waitForTimeout(450);
    await open.click();
    const dialog = page.getByRole("dialog", { name: "Message Rodrigo" });
    const message = dialog.getByRole("textbox", { name: "Message" });
    await message.click();
    await message.pressSequentially("Can I edit a post after I schedule it?", { delay: 55 });
    const send = dialog.getByRole("button", { name: "Send message" });
    await send.hover();
    await page.waitForTimeout(600);
    await send.click();
    await expect(dialog.getByText(reply)).toBeVisible();
    await page.waitForTimeout(1000);
  });
});

test("founder-first-message", async ({ page, request }) => {
  const greeting = "Hey! How’s OpenPost going so far? Anything I can help with?";
  const answer = "Hey! Can you help me connect Instagram?";
  await openFounderDemo(page, request, { greeting });
  const notification = page.getByRole("button", { name: "New message from Rodrigo" });
  await expect(notification).toBeInViewport();
  await record(page, async () => {
    await notification.hover();
    await page.waitForTimeout(900);
    await notification.click();
    const dialog = page.getByRole("dialog", { name: "Message Rodrigo" });
    const log = dialog.getByRole("log");
    await expect(log.getByText(greeting)).toBeInViewport();
    await page.waitForTimeout(1500);
    const message = dialog.getByRole("textbox", { name: "Message" });
    await message.click();
    await message.pressSequentially(answer, { delay: 55 });
    const send = dialog.getByRole("button", { name: "Send message" });
    await send.hover();
    await page.waitForTimeout(450);
    await send.click();
    await expect(log.getByText(answer)).toBeInViewport();
    await page.waitForTimeout(1000);
  });
});

test("feedback-preview", async ({ page, request }) => {
  await openStudioPage(page, request, "/publications");
  await page.keyboard.press("ControlOrMeta+Alt+KeyF");
  await expect(page.getByRole("dialog", { name: "Mark the part you mean" })).toBeVisible();
  await record(page, async () => {
    await page.mouse.move(110, 30);
    await page.mouse.down();
    await page.mouse.move(370, 158, { steps: 30 });
    await page.mouse.up();
    const preview = page.getByRole("button", { name: "Preview screenshot" });
    await expect(preview).toBeVisible();
    await page.waitForTimeout(1050);
    await preview.click();
    await expect(page.getByRole("dialog", { name: "Image preview" })).toBeVisible();
    await page.waitForTimeout(1400);
    await page.keyboard.press("Escape");
    await expect(preview).toBeFocused();
  });
});

test("link-tracking", async ({ page, request }) => {
  await openStudioPage(page, request, "/analytics/links");
  await page.getByRole("button", { name: "New link", exact: true }).first().click();
  await page.locator("#link-destination").focus();
  await record(page, async () => {
    await page
      .locator("#link-destination")
      .pressSequentially("https://acorn.example/spring", { delay: 55 });
    await page.getByText("Tracking (UTM)", { exact: true }).click();
    await page.waitForTimeout(550);
    await page.locator("#link-utm-source").pressSequentially("newsletter", { delay: 100 });
    await page
      .getByText("https://acorn.example/spring?utm_source=newsletter", { exact: true })
      .scrollIntoViewIfNeeded();
    await page.waitForTimeout(400);
  });
  await expect(page.locator("#link-utm-source")).toHaveValue("newsletter");
});

test("scratchpad-capture", async ({ page, request }) => {
  await openStudioPage(page, request, "/ideas");
  const note = page.getByRole("textbox", { name: "New note" });
  await note.focus();
  await record(page, async () => {
    for (const text of ["Show the new prints", "Film a studio tour"]) {
      await page.keyboard.type(text, { delay: 70 });
      await page.keyboard.press("Enter");
      await expect(page.getByText(text, { exact: true }).first()).toBeVisible();
      await expect(note).toBeFocused();
      await page.waitForTimeout(600);
    }
  });
});

test("find-people", async ({ page, request }) => {
  await openDisabledGrow(page, request);
  await page.getByRole("button", { name: "Toggle sidebar", exact: true }).press("Enter");
  const open = page.getByRole("link", { name: "Open account details" });
  await expect(open).toBeVisible();
  await record(page, async () => {
    await page.waitForTimeout(1000);
    await open.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("garden.bsky.social");
    await page.waitForTimeout(950);
    const grow = dialog.getByRole("checkbox", { name: /^Grow/ });
    await grow.click();
    await expect(grow).toBeChecked();
    await page.mouse.move(790, 710);
    await page.waitForTimeout(800);
  });
});

test("studio-templates", async ({ page, request }) => {
  await openStudioPage(page, request, "/studio");
  const templates = page.getByRole("link", { name: "Templates", exact: true });
  await expect(templates).toBeVisible();
  await record(page, async () => {
    await page.waitForTimeout(750);
    await templates.click();
    await page.waitForTimeout(800);
    await page.getByRole("tab", { name: "Screenshots" }).click();
    const chat = page.getByRole("button", { name: "Group chat", exact: true });
    await expect(chat.locator("img")).toBeVisible();
    await page.waitForTimeout(1500);
    await chat.click();
    await expect(page.getByRole("textbox", { name: "Message 1", exact: true })).toBeVisible();
    await page.mouse.move(790, 710);
  });
});

test("prompt-examples", async ({ page, request }) => {
  await openStudioPage(page, request, "/prompts");
  const search = page.getByRole("searchbox", { name: "Search prompts" });
  const row = page.getByRole("article").filter({ hasText: "top 3 priorities" });
  await expect(row).toBeVisible();
  await record(page, async () => {
    await search.pressSequentially("priorities", { delay: 150 });
    await page.waitForTimeout(950);
    await page.getByText("Show examples", { exact: true }).click();
    await expect(row).toContainText("ship the beta");
    await page.mouse.move(790, 710);
    await page.waitForTimeout(2000);
  });
});

test("media-filters", async ({ page, request }) => {
  const { token } = await registerUser(request, "iris@studio.example");
  const workspace = await createWorkspace(request, token, "Studio");
  await authenticatePage(page, token);
  const samples = [
    ["brand/features/source/ideas.webp", "kit-idea.webp"],
    ["social/openpost/posts/media-studio-landscape.png", "kit-studio.png"],
    ["brand/features/source/grow.webp", "kit-grow.webp"],
    ["social/openpost/posts/publish-everywhere-portrait.png", "kit-poster.png"],
    ["brand/features/source/media.webp", "kit-art.webp"],
    ["social/openpost/posts/one-workspace-landscape.png", "kit-team.png"],
  ] as const;
  for (const [source, name] of samples) {
    const upload = await request.post("/api/v1/media/upload", {
      headers: { Authorization: `Bearer ${token}` },
      multipart: {
        workspace_id: workspace.id,
        file: {
          name,
          mimeType: name.endsWith(".webp") ? "image/webp" : "image/png",
          buffer: await readFile(new URL(`../../assets/${source}`, import.meta.url)),
        },
      },
    });
    expect(upload.ok(), await upload.text()).toBeTruthy();
  }
  await page.goto("/media");
  await page.getByRole("button", { name: "Toggle sidebar", exact: true }).press("Enter");
  const search = page.getByLabel("Search media", { exact: true });
  await search.fill("kit");
  await expect(page.getByText("kit-team.png")).toBeVisible();
  await page.waitForFunction(() => Array.from(document.images).every((image) => image.complete));
  await record(page, async () => {
    await page.getByRole("button", { name: "Filters", exact: true }).click();
    await page.waitForTimeout(900);
    await page.getByLabel("Aspect ratio", { exact: true }).click();
    await page.waitForTimeout(800);
    await page.getByRole("option", { name: "Square" }).click();
    await page.waitForTimeout(900);
    await page.keyboard.press("Escape");
    await expect(page.getByText("kit-team.png")).toHaveCount(0);
    await page.mouse.move(790, 710);
  });
  await expect(search).toHaveValue("kit");
  await expect(page.getByText("kit-art.webp")).toBeVisible();
});

test("client-connection", async ({ page, request }) => {
  const { open, dialog } = await openClientLinks(page, request);
  await record(page, async () => {
    await open.click();
    for (const name of ["Instagram", "Pinterest", "1 day"]) {
      await page.waitForTimeout(900);
      await dialog.getByRole("button", { name, exact: true }).click();
    }
    await page.waitForTimeout(850);
    await dialog.getByRole("button", { name: "Create link" }).click();
    await page.waitForTimeout(950);
    await dialog.getByRole("button", { name: "Copy link" }).click();
    await expect(dialog.getByRole("status")).toHaveText("Copied");
  });
  await dialog.getByRole("button", { name: "Done" }).click();
  await open.click();
  await expect(dialog.getByRole("button", { name: "Revoke link" })).toBeVisible();
});

test.afterEach(() => {
  const result = test.info();
  if (result.status === "passed") {
    execFileSync(process.execPath, ["scripts/encode-changelog.mjs", result.title], {
      stdio: "inherit",
    });
  }
});

async function record(page: Page, action: () => Promise<void>) {
  const name = test.info().title;
  await mkdir(directory, { recursive: true });
  await page.evaluate(() => document.fonts.ready);
  // Playwright's action annotations flash the whole field and print labels over the UI.
  await page.evaluate(() => {
    const cursor = document.createElement("div");
    cursor.popover = "manual";
    cursor.inert = true;
    cursor.setAttribute("aria-hidden", "true");
    cursor.style.cssText =
      "position:fixed;inset:0 auto auto 0;margin:0;padding:0;border:0;background:none;overflow:visible;width:0;height:0;pointer-events:none;transform:translate(-50px,-50px)";
    cursor.innerHTML = `<span style="position:absolute;left:-10px;top:-10px;width:18px;height:18px;border:1px solid #d65313;background:#e85c1959;border-radius:50%;opacity:0"></span>
      <svg style="position:absolute;left:-3px;top:-2px;filter:drop-shadow(0 2px 2px #0005)" width="26" height="26" viewBox="0 0 26 26"><path d="M3.5 2.5v18.2l4.6-4.4 3 7 3.3-1.4-3-6.8h6.4z" fill="#111" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>`;
    document.documentElement.append(cursor);
    cursor.showPopover();
    let seen = false;
    function move(event: PointerEvent) {
      cursor.style.transition =
        seen && event.type === "pointermove" && !event.buttons
          ? "transform 220ms ease-in-out"
          : "none";
      cursor.style.transform = `translate(${event.clientX}px,${event.clientY}px)`;
      seen = true;
    }
    window.addEventListener("pointermove", move, true);
    window.addEventListener(
      "pointerdown",
      (event) => {
        move(event);
        cursor.firstElementChild!.animate(
          [
            { opacity: 1, transform: "scale(.55)" },
            { opacity: 0, transform: "scale(1.7)" },
          ],
          340,
        );
      },
      true,
    );
  });
  await page.screencast.start({
    path: directory + "/" + name + ".webm",
    size: viewport,
  });
  try {
    await page.waitForTimeout(600);
    await action();
    await page.waitForTimeout(1700);
  } finally {
    await page.screencast.stop();
  }
}

test("telegram-connection", async ({ page, request }) => {
  const { token } = await registerUser(request, "lina@studio.example");
  const workspace = await createWorkspace(request, token, "Studio");
  await authenticatePage(page, token);
  const account = {
    id: randomUUID(),
    workspace_id: workspace.id,
    platform: "telegram",
    account_username: "studio_updates",
    is_active: true,
    publishing_backend: "zernio",
    zernio_managed: true,
    capability_checked_at: new Date().toISOString(),
  };
  let confirmed = false;
  const state = randomUUID();
  await page.route("**/api/v1/accounts/providers?**", (route) =>
    route.fulfill({
      json: ["telegram", "googlebusiness", "pinterest"].map((platform) => ({
        platform,
        auth_mode: "zernio",
        status: "available",
        configured: true,
        readiness: { state: "healthy", connectable: true },
        zernio_available: true,
        zernio_managed: true,
      })),
    }),
  );
  await page.route("**/api/v1/accounts?**", (route) =>
    route.fulfill({ json: confirmed ? [account] : [] }),
  );
  await page.route("**/api/v1/accounts/zernio/connect", (route) =>
    route.fulfill({
      json: {
        auth_url: "",
        telegram: {
          state,
          bot_username: "LateScheduleBot",
          code: "ZRN-DEMO42",
          expires_at: new Date(Date.now() + 900000).toISOString(),
        },
      },
    }),
  );
  await page.route("**/api/v1/accounts/zernio/complete", (route) => {
    expect(route.request().postDataJSON()).toEqual({ state });
    confirmed = true;
    return route.fulfill({ json: { workspace_id: workspace.id, account_ids: [account.id] } });
  });
  await page.goto("/accounts");
  const connect = page
    .getByTestId("provider-card-telegram")
    .getByRole("button", { name: "Connect", exact: true });
  await expect(connect).toBeVisible();
  await record(page, async () => {
    await connect.click();
    const dialog = page.getByRole("dialog", { name: "Connect Telegram" });
    await expect(dialog.getByText("ZRN-DEMO42")).toBeVisible();
    await page.waitForTimeout(2100);
    await dialog.getByRole("button", { name: "Copy", exact: true }).click();
    await page.waitForTimeout(2500);
    await dialog.getByRole("button", { name: "Check connection" }).click();
    await expect(dialog).toBeHidden();
  });
  await expect(page.getByText(/studio_updates/).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Reconnect account" })).toHaveCount(0);
});

// Use a local draft and sample provider capabilities. No OAuth or provider writes.
async function openVideoSettings(
  page: Page,
  request: APIRequestContext,
  provider: "youtube" | "facebook",
  settings: Record<string, string>[],
) {
  const { token } = await registerUser(request, `clip-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, token, "Studio");
  const id = randomUUID();
  execute(
    `INSERT INTO social_accounts (id,workspace_id,slug,platform,account_id,account_username,access_token_encrypted,is_active) VALUES ('${id}','${workspace.id}','studio','${provider}','${id}','Studio','\\x00',true);`,
  );
  const upload = await request.post("/api/v1/media/upload", {
    headers: { Authorization: `Bearer ${token}` },
    multipart: {
      workspace_id: workspace.id,
      file: {
        name: "lisbon.mp4",
        mimeType: "video/mp4",
        buffer: await readFile(
          new URL("../app/fixtures/product-demos/lisbon-praca.mp4", import.meta.url),
        ),
      },
    },
  });
  expect(upload.ok(), await upload.text()).toBeTruthy();
  const profile = provider === "youtube" ? "video_post" : "short_video";
  const post = await createPublication(request, token, workspace.id, "A morning in Lisbon", {
    contentProfile: profile,
    social_account_ids: [id],
    mediaIDs: [(await upload.json()).id],
  });
  const readiness = { state: "healthy", publishable: true };
  await page.route("**/api/v1/capabilities/resolve", (route) =>
    route.fulfill({
      json: {
        accounts: [
          {
            account_id: id,
            provider,
            profile,
            output_profile: provider === "youtube" ? "youtube.video" : "facebook.reel",
            compatible: true,
            text_limit: 5000,
            media: { min_count: 1, max_count: 1, allowed_mimes: ["video/mp4"] },
            settings: settings.map((field) => ({
              scope: "destination",
              group: "content",
              required: false,
              message_key: "",
              type: "text",
              ...field,
            })),
            issues: [],
            active_constraints: {},
            immediate_readiness: readiness,
            scheduled_readiness: readiness,
          },
        ],
      },
    }),
  );
  await authenticatePage(page, token);
  await page.goto("/publications/" + post.id);
  await page.locator("#composer-destination-" + id).click();
  await openComposerPlatformSettings(page);
  await expect(page.getByRole("dialog")).toBeVisible();
  return async () => {
    const response = await request.get("/api/v1/publications/" + post.id, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(response.ok()).toBeTruthy();
    return (await response.json()).renditions[0].settings;
  };
}

test("youtube-translations", async ({ page, request }) => {
  const saved = await openVideoSettings(page, request, "youtube", [
    {
      key: "default_language",
      label: "Original language",
      control: "language",
    },
    {
      key: "localizations",
      label: "Translated titles and descriptions",
      control: "structured_editor",
      type: "json",
    },
  ]);
  await page.locator("#destination-setting-default_language").fill("en");
  const language = page.locator("#destination-setting-localizations");
  await expect(language).toBeVisible();
  await record(page, async () => {
    await language.pressSequentially("pt-PT", { delay: 95 });
    await page.getByRole("button", { name: "Add translation" }).click();
    await page
      .getByLabel("Translated title", { exact: true })
      .pressSequentially("Uma manhã em Lisboa", { delay: 72 });
    await page
      .getByRole("dialog")
      .locator("textarea")
      .pressSequentially("Do Rossio até ao Tejo.", { delay: 55 });
  });
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect.poll(saved).toMatchObject({
    default_language: "en",
    localizations: {
      "pt-PT": { title: "Uma manhã em Lisboa", description: "Do Rossio até ao Tejo." },
    },
  });
});

test("youtube-captions", async ({ page, request }) => {
  const saved = await openVideoSettings(page, request, "youtube", [
    {
      key: "caption_tracks",
      label: "Caption tracks",
      control: "structured_editor",
      type: "json",
      group: "media_accessibility",
    },
  ]);
  const addTrack = async (code: string, name: string, line: string) => {
    await page
      .locator("#destination-setting-caption_tracks")
      .pressSequentially(code, { delay: 100 });
    await page.getByLabel("Display name").last().pressSequentially(name, { delay: 80 });
    await page.getByLabel("Upload captions").setInputFiles({
      name: code + ".vtt",
      mimeType: "text/vtt",
      buffer: Buffer.from("WEBVTT\n\n00:00.000 --> 00:01.000\n" + line),
    });
    await expect(page.getByRole("button", { name: "Remove " + code + " captions" })).toBeVisible();
  };
  await addTrack("en", "English", "A morning in Lisbon");
  await record(page, async () => {
    await addTrack("pt", "Português", "Uma manhã em Lisboa");
    await addTrack("es", "Español", "Una mañana en Lisboa");
  });
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect.poll(async () => (await saved()).caption_tracks).toHaveLength(3);
});

test("facebook-cover", async ({ page, request }) => {
  const saved = await openVideoSettings(page, request, "facebook", [
    {
      key: "thumbnail_media_id",
      label: "Thumbnail",
      control: "media_picker",
      type: "media",
      group: "media_accessibility",
    },
  ]);
  const frames = page.getByRole("group", { name: "Frames from this video" }).getByRole("button");
  await expect(frames).toHaveCount(5);
  const apply = page.getByRole("button", { name: "Use this frame", exact: true });
  await apply.scrollIntoViewIfNeeded();
  await record(page, async () => {
    for (const index of [1, 3, 2]) {
      await frames.nth(index).click();
      await page.waitForTimeout(900);
    }
    await apply.click();
    await expect(
      page.getByRole("img", { name: "A custom cover image is selected." }),
    ).toBeVisible();
  });
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect.poll(async () => (await saved()).thumbnail_media_id).toBeTruthy();
});

test("choose-what-to-sync", async ({ page, request }) => {
  const { token } = await registerUser(request, "rosa@studio.example");
  const workspace = await createWorkspace(request, token, "Acorn Studio");
  const account = seedConnectedAccount(workspace.id, "acorn.bsky.social");
  await authenticatePage(page, token);
  await page.goto(`/accounts?workspace_id=${workspace.id}&setup_accounts=${account}`);
  const dialog = page.getByRole("dialog", { name: "Choose what to sync" });
  await expect(dialog).toBeVisible();
  await record(page, async () => {
    await page.waitForTimeout(1500);
    await dialog.getByRole("switch", { name: /Direct messages/ }).click();
    await page.waitForTimeout(1100);
    await dialog.getByRole("switch", { name: /Grow/ }).click();
    await page.waitForTimeout(1600);
  });
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();
  const saved = await request.get(
    `/api/v1/account-features?workspace_id=${workspace.id}&account_ids=${account}`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  expect(await saved.json()).toContainEqual(
    expect.objectContaining({ feature: "grow", stored_enabled: true }),
  );
});
