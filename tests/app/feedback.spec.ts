import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { chromium, expect, test, type Page } from "@playwright/test";
import { authenticatePage, createWorkspace, registerUser } from "./helpers";

test("feedback stays intact while sending and can be edited after a failed attempt", async ({
  page,
  request,
}) => {
  const { token } = await registerUser(request, `feedback-pending-${randomUUID()}@example.com`);
  await createWorkspace(request, token, "Studio");
  await authenticatePage(page, token);
  const pending = Promise.withResolvers<void>();
  await page.route("**/api/v1/feedback", async (route) => {
    await pending.promise;
    await route.fulfill({ status: 503, json: { detail: "Try later." } });
  });
  await page.goto("/publications");
  await expect(page.getByTestId("sidebar-new-post")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+Alt+KeyF");
  await page.getByRole("button", { name: "Skip screenshot" }).click();
  const dialog = page.getByRole("dialog", { name: "Send feedback" });
  const text = dialog.getByRole("textbox");
  await text.fill("The date disappeared.");
  const sent = page.waitForRequest((r) => r.method() === "POST" && r.url().endsWith("/feedback"));
  await dialog.getByRole("button", { name: "Send report" }).click();
  await sent;
  try {
    await expect(text).not.toBeEditable({ timeout: 1500 });
    await page.keyboard.press("Escape");
    await expect(dialog).toBeVisible();
  } finally {
    pending.resolve();
  }
  await expect(dialog.getByText("Try later.")).toBeVisible();
  await expect(text).toBeEditable();
  await expect(text).toHaveValue("The date disappeared.");
});

test("send feedback marks part of the page before the form opens", async ({ page, request }) => {
  const auth = await registerUser(request, `feedback-${randomUUID()}@example.com`);
  await createWorkspace(request, auth.token, "Feedback workspace");
  await authenticatePage(page, auth.token);
  const team = "the OpenPost team on Discord";
  let recipient = team;
  let submitted: {
    category?: string;
    recipient?: string;
    screenshot?: { data: string };
    diagnostics?: { failed_requests: unknown[] };
  } = {};
  await page.route("**/api/v1/feedback", (route) => {
    submitted = route.request().postDataJSON();
    if (submitted.recipient !== recipient) {
      return route.fulfill({ status: 409, json: { detail: "Recipient changed" } });
    }
    return route.fulfill({
      json: { queued: true, job_id: "job", recipient },
    });
  });
  // An API failure before a reload still counts as a recent error.
  const failedOnce = page.waitForResponse((response) => response.status() === 500);
  let failed = false;
  await page.route(/\/api\/v1\/publications(\?|$)/, (route) => {
    if (failed) return route.continue();
    failed = true;
    return route.fulfill({ status: 500, json: { detail: "e2e failure" } });
  });
  await page.goto("/publications");
  await failedOnce;
  // The page notes the failure when it reads the answer, a moment after the network has it.
  await page.waitForFunction(() =>
    Object.values(sessionStorage).some((kept: string) => kept.includes('"status":500')),
  );
  await page.reload();
  await expect(page.getByTestId("sidebar-new-post")).toBeVisible();

  await page.getByTestId("profile-menu-trigger").click();
  await page.getByRole("menuitem", { name: /^Send feedback\b/ }).click();
  const marking = page.getByRole("dialog", { name: "Mark the part you mean" });
  await expect(marking).toBeVisible();
  await page.mouse.move(120, 120);
  await page.mouse.down();
  await page.mouse.move(420, 320, { steps: 5 });
  await page.mouse.up();

  const form = page.getByRole("dialog", { name: "Send feedback" });
  await expect(form).toBeVisible();
  await expect(marking).toHaveCount(0);
  await expect(form.getByText(team, { exact: false })).toBeInViewport();
  const image = form.getByRole("img", { name: "Include a screenshot" });
  await expect(image).toBeVisible();
  const screenshot = await image.getAttribute("src");
  const inspect = form.getByRole("button", { name: "Preview screenshot" });
  await inspect.click({ timeout: 3000 });
  const previewDialog = page.getByRole("dialog", { name: "Image preview" });
  await expect(previewDialog.locator("img")).toHaveAttribute("src", screenshot!);
  await previewDialog.getByRole("button", { name: "Zoom in" }).click();
  await expect(previewDialog.getByRole("button", { name: "Zoom out" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(inspect).toBeFocused();
  await form.getByRole("button", { name: "Mark again" }).click();
  await expect(marking).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(form).toBeVisible();

  await expect(form.getByRole("radio", { name: "Bug", exact: true })).toBeChecked();
  await form.getByRole("radio", { name: "Idea", exact: true }).click();
  await expect(form.getByRole("radio", { name: "Idea", exact: true })).toBeChecked();
  await form.getByRole("textbox").fill("Remember where I stopped scrolling.");
  await expect(form.getByRole("textbox")).toBeInViewport({ ratio: 1 });

  await form.getByRole("checkbox", { name: /Include diagnostics/ }).click();
  await form.getByText("Preview diagnostics").click();
  // The preview slides open, so its words are readable a moment after the click.
  await expect.poll(() => form.locator("pre").innerText()).toContain("failed_requests");
  const preview = JSON.parse(await form.locator("pre").innerText());
  const send = form.getByRole("button", { name: "Send report" });
  await expect(send).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 390, height: 710 });
  await expect(send).toBeInViewport({ ratio: 1 });
  await send.click();
  await expect(form.getByText("Report received")).toBeVisible();
  expect(submitted.category).toBe("idea");
  expect(submitted.screenshot?.data.length).toBeGreaterThan(1000);
  expect(screenshot).toBe(`data:image/jpeg;base64,${submitted.screenshot?.data}`);
  expect(submitted.diagnostics?.failed_requests.length).toBeGreaterThan(0);
  expect(submitted.diagnostics).toEqual(preview);
  await form.getByRole("button", { name: "Done" }).click();
  await page.keyboard.press("ControlOrMeta+Alt+KeyF");
  await marking.getByRole("button", { name: "Skip screenshot" }).click();
  await expect(form.getByRole("checkbox", { name: /Include diagnostics/ })).not.toBeChecked();
  await form.getByRole("textbox").fill("A date was missing.");
  await form.getByRole("button", { name: "Include a screenshot" }).click();
  await expect(marking).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(form.getByRole("textbox")).toHaveValue("A date was missing.");
  await expect(image).toHaveCount(0);
  // The operator changed the destination while this report was open.
  recipient = "Example support";
  await page.route("**/api/v1/feedback/config", async (route) => {
    const config = await route.fetch();
    return route.fulfill({ json: { ...(await config.json()), recipient } });
  });
  await send.click();
  await expect(form.getByText(/The recipient changed/)).toBeInViewport();
  await expect(form.getByText(/Example support/)).toBeInViewport();
  expect(submitted).toEqual({ category: "bug", message: "A date was missing.", recipient: team });
  await send.click();
  await expect(form.getByText("Report received")).toBeVisible();
  expect(submitted).toEqual({ category: "bug", message: "A date was missing.", recipient });
});

test("the screenshot keeps text on one line in a zoomed window", async ({
  request,
  baseURL,
  launchOptions,
}, testInfo) => {
  const { token } = await registerUser(request, `feedback-zoom-${randomUUID()}@example.com`);
  await createWorkspace(request, token, "Studio");
  // Browser zoom is a profile setting. Playwright's own scale factor lays text out differently.
  const profile = testInfo.outputPath("zoomed");
  await mkdir(`${profile}/Default`, { recursive: true });
  const level = Math.log(1.1) / Math.log(1.2);
  await writeFile(
    `${profile}/Default/Preferences`,
    JSON.stringify({ partition: { default_zoom_level: { x: level } } }),
  );
  const context = await chromium.launchPersistentContext(profile, {
    ...launchOptions,
    channel: "chromium",
    baseURL,
    viewport: { width: 1905, height: 957 },
  });
  try {
    const page = context.pages()[0]!;
    await authenticatePage(page, token);
    await page.goto("/compose");
    const hint = page.locator('[data-placeholder="Share a launch, lesson or update…"]').first();
    await expect(hint).toBeVisible();
    expect(await page.evaluate(() => devicePixelRatio)).toBeCloseTo(1.1);
    const line = (await hint.boundingBox())!;
    await page.keyboard.press("ControlOrMeta+Alt+KeyF");
    const shot = page.getByRole("dialog", { name: "Mark the part you mean" }).locator("img");
    await expect(shot).toBeVisible();
    // Writing shows as contrast between neighbouring pixels: some on the line, none under it.
    const [on, under] = await shot.evaluate((image: HTMLImageElement, line) => {
      const canvas = document.createElement("canvas");
      [canvas.width, canvas.height] = [image.naturalWidth, image.naturalHeight];
      const context = canvas.getContext("2d")!;
      context.drawImage(image, 0, 0);
      const scale = image.naturalWidth / image.width;
      return [line.y, line.y + line.height].map((top) => {
        const [x, y, width, height] = [line.x, top, line.width, line.height].map((side) =>
          Math.round(side * scale),
        );
        const { data } = context.getImageData(x!, y!, width!, height!);
        let edges = 0;
        for (let i = 4; i < data.length; i += 4)
          if (Math.abs(data[i]! - data[i - 4]!) > 40) edges++;
        return edges;
      });
    }, line);
    expect(on).toBeGreaterThan(200);
    expect(under).toBe(0);
  } finally {
    await context.close();
  }
});

test.describe("Hosted feedback", () => {
  // The worker would otherwise handle the next navigation before the Cloud fixture.
  test.use({ serviceWorkers: "block" });
  const recipient = "Rodrigo on Discord";

  async function enableFounderChat(page: Page) {
    await page.route(
      (url) => ["/onboarding", "/publications"].includes(url.pathname),
      async (route) => {
        const response = await route.fetch();
        await route.fulfill({
          response,
          body: (await response.text()).replace(
            "<head>",
            '<head><meta name="openpost-edition" content="cloud">',
          ),
        });
      },
    );
    let enabled = true;
    await page.route("**/api/v1/feedback/config", async (route) => {
      const config = await route.fetch();
      await route.fulfill({
        json: {
          ...(await config.json()),
          conversation_enabled: enabled,
          conversation_attachments: enabled,
          conversation_recipient: recipient,
        },
      });
    });
    return () => {
      enabled = false;
    };
  }

  const entry = (id: string, text: string, from_founder = false) => ({
    id,
    text,
    from_founder,
    created_at: new Date().toISOString(),
    status: "sent",
    has_screenshot: false,
    has_diagnostics: false,
  });

  test("Hosted chat and the owner inbox stay in the sidebar without repeating in the profile menu", async ({
    page,
    request,
  }) => {
    const { token } = await registerUser(request, `support-${randomUUID()}@example.com`);
    await createWorkspace(request, token, "Support");
    await authenticatePage(page, token);
    await enableFounderChat(page);
    await page.goto("/publications");
    const sidebar = page.getByTestId("sidebar-footer-navigation");
    const trigger = page.getByTestId("profile-menu-trigger");
    async function checkSidebarAction(name: string) {
      const action = sidebar.getByRole("button", { name, exact: true });
      await expect(action).toBeVisible();
      await trigger.click();
      await expect(page.getByRole("menuitem", { name: "Help", exact: true })).toBeVisible();
      await expect(page.getByRole("menuitem", { name })).toHaveCount(0);
      await page.keyboard.press("Escape");
      return action;
    }
    await checkSidebarAction("Message Rodrigo");
    await page.route(/\/api\/v1\/app\/bootstrap/, async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      Object.assign(body.user, { is_admin: true, is_cloud_owner: true });
      await route.fulfill({ response, json: body });
    });
    await page.reload();
    const inbox = await checkSidebarAction("Customer inbox");
    await inbox.click();
    await expect(page).toHaveURL(/settings\?tab=owner-inbox/);
    await expect(page.getByRole("dialog", { name: "Message Rodrigo" })).toHaveCount(0);
  });

  test("details keep a long conversation anchored and the composer in reach", async ({
    page,
    request,
  }) => {
    const { token } = await registerUser(request, `thread-${randomUUID()}@example.com`);
    await authenticatePage(page, token);
    await enableFounderChat(page);
    const messages = Array.from({ length: 24 }, (_, i) =>
      entry(
        String(i + 1),
        i % 2
          ? "Thanks, I can see what happened. Could you send a screenshot of the date picker?"
          : "I picked Friday for my post, but when I open it again it says Thursday.",
        i % 2 === 1,
      ),
    );
    messages[23]!.text = "I’ll check the time zone on my side too.";
    await page.route("**/api/v1/feedback/conversation", (r) =>
      r.fulfill({ json: { messages, has_older: false } }),
    );
    await page.route("**/api/v1/feedback/conversation/unread", (r) =>
      r.fulfill({ json: { unread: false } }),
    );
    await page.route("**/api/v1/feedback/conversation/read", (r) => r.fulfill({ status: 204 }));
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/onboarding");
    const open = page.getByRole("button", { name: "Message Rodrigo" });
    const panel = page.getByRole("dialog", { name: "Message Rodrigo" });
    await open.click();
    const latest = panel.getByText(messages[23]!.text);
    await expect(latest).toBeInViewport({ ratio: 1 });
    const details = panel.getByRole("button", { name: "Screenshot and details" });
    const text = panel.getByRole("textbox", { name: "Message" });
    await text.fill("Here’s the date I picked.");
    await details.click();
    await panel.getByRole("radio", { name: "Bug" }).click();
    await expect(latest).toBeInViewport({ ratio: 1 });
    await expect(text).toBeInViewport({ ratio: 1 });
    await expect(panel.getByRole("button", { name: "Send message" })).toBeInViewport({ ratio: 1 });
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    await page.setViewportSize({ width: 390, height: 812 });
    await page.setViewportSize({ width: 320, height: 650 });
    await page.evaluate(() => {
      document.documentElement.dir = "rtl";
      document.documentElement.style.fontSize = "20px";
    });
    await expect(panel.getByRole("button", { name: "Send message" })).toBeInViewport({ ratio: 1 });
    await expect(text).toBeInViewport({ ratio: 1 });
    await details.click();
    await expect(latest).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    await open.click();
    await expect(text).toHaveValue("Here’s the date I picked.");
  });

  test("a founder message reaches a new customer before they write anything", async ({
    page,
    request,
  }) => {
    const { token } = await registerUser(request, `welcome-${randomUUID()}@example.com`);
    await authenticatePage(page, token);
    await enableFounderChat(page);
    const greeting = "Hey! How’s your first post going? Anything I can help with?";
    const receipts: string[] = [];
    await page.route("**/api/v1/feedback/conversation/unread", (route) =>
      route.fulfill({ json: { unread: receipts.length === 0 } }),
    );
    await page.route("**/api/v1/feedback/conversation/read", async (route) => {
      receipts.push(route.request().postDataJSON().message_id);
      await route.fulfill({ status: 204 });
    });
    await page.route("**/api/v1/feedback/conversation", (route) =>
      route.fulfill({ json: { messages: [entry("7", greeting, true)], has_older: false } }),
    );
    const badge = page.getByRole("button", { name: "New message from Rodrigo" });
    const form = page.getByRole("dialog", { name: "Message Rodrigo" });
    await page.goto("/onboarding");
    await expect(badge).toBeVisible();
    await expect(form).toBeHidden();
    await createWorkspace(request, token, "Indigo Clay");
    await page.goto("/publications");
    await expect(badge).toBeInViewport({ ratio: 1 });
    await page.setViewportSize({ width: 320, height: 650 });
    await page.evaluate(() => {
      document.documentElement.dir = "rtl";
      document.documentElement.style.fontSize = "20px";
    });
    await expect(badge).toBeInViewport({ ratio: 1 });
    await expect(page.getByText(greeting)).toHaveCount(0);
    expect(receipts).toEqual([]);
    await badge.click();
    await expect(form.getByRole("log").getByText(greeting)).toBeInViewport();
    await expect.poll(() => receipts).toEqual(["7"]);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: "Message Rodrigo" })).toBeVisible();
    await expect(badge).toBeHidden();
  });

  test("message the founder before creating a workspace and from posts", async ({
    page,
    request,
  }) => {
    const email = `founder-${randomUUID()}@example.com`;
    const { token } = await registerUser(request, email);
    await authenticatePage(page, token);
    const disableChat = await enableFounderChat(page);
    const messages: unknown[] = [];
    const history: unknown[] = [];
    let unread = false;
    let retryKey: string | undefined;
    await page.route("**/api/v1/feedback/conversation/unread", (route) =>
      route.fulfill({ json: { unread } }),
    );
    await page.route("**/api/v1/feedback/conversation/read", async (route) => {
      expect(route.request().postDataJSON()).toEqual({
        message_id: history.length === 2 ? "2" : "4",
      });
      unread = false;
      await route.fulfill({ status: 204 });
    });
    await page.route("**/api/v1/feedback/conversation", async (route) => {
      if (route.request().method() === "GET") {
        await route.fulfill({ json: { messages: history, has_older: false } });
        return;
      }
      const key = route.request().headers()["idempotency-key"];
      expect(key).toBeTruthy();
      if (messages.length === 1 && !retryKey) {
        retryKey = key;
        await route.fulfill({ status: 503, json: { detail: "Unavailable" } });
        return;
      }
      if (retryKey) expect(key).toEqual(retryKey);
      const body = route.request().postDataJSON();
      messages.push(body);
      history.push(entry(String(history.length + 1), body.message));
      await route.fulfill({ status: 204 });
    });
    const open = page.getByRole("button", { name: "Message Rodrigo" });
    const form = page.getByRole("dialog", { name: "Message Rodrigo" });
    const text = form.getByRole("textbox", { name: "Message" });
    const send = form.getByRole("button", { name: "Send message" });
    await page.goto("/onboarding");
    await expect(page.getByText(/founder of OpenPost/)).toBeVisible();
    await open.click();
    await expect(form.getByText(/I’m here for it/)).toBeVisible();
    await text.fill("Can I use a second account?");
    await send.click();
    const log = form.getByRole("log", { name: "Conversation with Rodrigo" });
    await expect(log.getByText("Can I use a second account?")).toBeVisible();
    await expect(form.getByText(/within a few hours/)).toBeVisible();
    await expect(form.getByText(email, { exact: false })).toHaveCount(0);
    expect(messages).toEqual([
      { category: "question", message: "Can I use a second account?", recipient },
    ]);
    await page.keyboard.press("Escape");
    await expect(form).toBeHidden();
    history.push(entry("2", "Yes, you can connect another one from Accounts.", true));
    unread = true;
    const workspace = await createWorkspace(request, token, "Indigo Clay");
    await page.goto("/publications");
    const badge = page.getByRole("button", { name: "New message from Rodrigo" });
    await expect(badge).toBeVisible();
    await badge.click();
    await expect(log.getByText(/connect another one/)).toBeVisible();
    await expect.poll(() => unread).toBe(false);
    await expect(text).toHaveValue("");
    await text.fill("My post lost its date.");
    await form.getByText("Screenshot and details").click();
    await form.getByRole("radio", { name: "Bug" }).click();
    await form.getByRole("button", { name: "Include a screenshot" }).click();
    await expect(page.getByRole("dialog", { name: "Mark the part you mean" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(text).toHaveValue("My post lost its date.");
    await form.getByText("Screenshot and details").click();
    // Keep the draft and retry accessible on a small phone.
    await page.setViewportSize({ width: 320, height: 650 });
    await page.evaluate(() => {
      document.documentElement.dir = "rtl";
      document.documentElement.style.fontSize = "20px";
    });
    await send.click();
    await expect.poll(() => retryKey).toBeTruthy();
    await expect(send).toBeEnabled();
    await expect(text).toHaveValue("My post lost its date.");
    await expect(send).toBeInViewport({ ratio: 1 });
    await send.click();
    await expect(log.getByText("My post lost its date.")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(form).toBeHidden();
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    await open.click();
    await expect(log.getByText(/connect another one/)).toBeVisible();
    await text.fill("I’m checking another post.");
    history.push(entry("4", "I’ll take a look now.", true));
    unread = true;
    await expect(log.getByText("I’ll take a look now.")).toBeInViewport({ timeout: 12000 });
    await expect.poll(() => unread).toBe(false);
    await expect(text).toHaveValue("I’m checking another post.");
    expect(messages).toHaveLength(2);
    expect(messages[1]).toEqual({
      message: "My post lost its date.",
      category: "bug",
      recipient,
      workspace_id: workspace.id,
    });
    disableChat();
    await page.reload();
    await open.click();
    await expect(form.getByRole("link", { name: "rodrigo@openpo.st" })).toHaveAttribute(
      "href",
      "mailto:rodrigo@openpo.st",
    );
    await expect(send).toHaveCount(0);
  });
});
