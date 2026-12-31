import { execute } from "./database";
import { randomUUID } from "node:crypto";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { authenticatePage, createWorkspace, registerUser } from "./helpers";

test.use({ serviceWorkers: "block" });

/** Opens a note's menu and picks an action, as the "…" on its card does. */
async function noteAction(page: Page, note: Locator, action: string) {
  await note.hover();
  await note.getByRole("button", { name: /^Actions for/ }).click();
  await page.getByRole("menuitem", { name: action, exact: true }).click();
}
/** The composer, where every note is written into a post. */
const composer = (page: Page) => page.getByRole("textbox", { name: "Post text", exact: true });

test("capture, plan, and turn a note into one draft without publishing a saved reference", async ({
  page,
  request,
}) => {
  test.setTimeout(90000);
  const auth = await registerUser(request, `scratchpad-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, auth.token, "Studio");
  await authenticatePage(page, auth.token);
  // Make the draft request finish first, including on reload.
  let drafts = page.waitForResponse(
    (r) => r.url().includes("/publications?") && r.url().includes("status=draft"),
  );
  await page.route("**/api/v1/scratchpad?*", async (route) => {
    await drafts;
    await route.continue();
  });
  await page.goto("/ideas");
  const input = page.getByRole("textbox", { name: "New note" });
  await expect(input).toBeVisible({ timeout: 15000 });
  await input.fill("https://example.org/post/7");
  await input.press("Enter");
  await expect(page.getByRole("link", { name: "example.org" })).toBeVisible();
  await noteAction(page, page.locator("article"), "Edit note");
  await page.getByRole("textbox", { name: "Original author" }).fill("Mia Lane");
  await page
    .getByRole("textbox", { name: "Saved excerpt" })
    .fill("My first chair took me six months. The second took a weekend.");
  await page.getByRole("button", { name: "Save note" }).click();
  await expect(page.getByText("Mia Lane")).toBeVisible();
  await input.fill("The seventh glaze test worked.");
  await input.press("Enter");
  const note = page
    .locator("article")
    .filter({ hasText: "The seventh glaze test worked." })
    .first();
  await expect(note).toBeVisible();
  await expect(input).toHaveValue("");
  await expect(input).toBeFocused();

  await page
    .locator("article")
    .filter({ hasText: "Mia Lane" })
    .getByRole("button", { name: "Write post", exact: true })
    .click();
  const take = page.getByRole("textbox", { name: "Add your take", exact: true });
  await expect(page.getByRole("region", { name: "Write post" })).toContainText("six months");
  await expect(take).toHaveValue("");
  await take.press("Escape");
  await noteAction(page, note, "Plan");
  const day = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
  const dates = page.getByRole("dialog", { name: "Choose date" });
  await dates.getByLabel("Choose date").fill(day);
  await dates.getByRole("button", { name: "Plan", exact: true }).click();
  const planned = note.getByRole("button", { name: /^Plan for / });
  await expect(planned).toBeVisible();
  drafts = page.waitForResponse(
    (r) => r.url().includes("/publications?") && r.url().includes("status=draft"),
  );
  await page.reload();
  await expect(planned).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem("mode-watcher-mode", "dark"));
  await page.reload();
  await expect(note).toBeVisible({ timeout: 15000 });
  await page.getByRole("button", { name: "Notes", exact: true }).click();
  await expect(page.getByRole("button", { name: "Notes", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.getByText("Visible to workspace editors")).toBeVisible();
  await note.getByRole("button", { name: "Write post" }).click();
  await expect(page).toHaveURL(/\/publications\/[0-9a-f-]+$/);
  await expect(composer(page)).toContainText("The seventh glaze test worked.");
  const posts = await request.get(
    "/api/v1/publications?workspace_id=" + workspace.id + "&status=draft",
    { headers: { Authorization: "Bearer " + auth.token } },
  );
  expect(await posts.json()).toMatchObject([
    { source_text: "The seventh glaze test worked.", status: "draft" },
  ]);
  await page.goto("/ideas");
  await expect(page.getByRole("link", { name: "example.org" })).toBeVisible();
  const made = page.locator("article").filter({ hasText: "The seventh glaze test worked." });
  await expect(made).toHaveCount(0);
  // The draft lives in Posts. Search still finds the note it came from.
  await page.getByRole("searchbox", { name: "Search", exact: true }).fill("seventh glaze");
  await expect(made).toHaveCount(1);
  await made.getByRole("link", { name: "Open post", exact: true }).click();
  await expect(composer(page)).toContainText("The seventh glaze test worked.");
});
test("Calendar puts an undated idea on a day and opens the same note in Ideas", async ({
  page,
  request,
}) => {
  await page.clock.setFixedTime(new Date("2026-09-11T12:00:00Z"));
  await page.setViewportSize({ width: 1440, height: 940 });
  const auth = await registerUser(request, `plan-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, auth.token, "Content");
  const headers = { Authorization: "Bearer " + auth.token };
  const source = await request.post("/api/v1/scratchpad", {
    headers,
    data: { workspace_id: workspace.id, text: "Friday launch notes" },
  });
  expect(source.ok()).toBe(true);
  const { id } = await source.json();
  await authenticatePage(page, auth.token);
  await page.goto("/calendar");
  await page.getByRole("button", { name: /Plan a date/ }).click();
  await page.getByRole("button", { name: "Friday launch notes" }).click();
  await page.getByLabel("Choose date", { exact: true }).fill("2026-09-18");
  await page.getByRole("button", { name: "Plan", exact: true }).click();
  const cell = page.locator('[data-calendar-day="2026-09-18"]');
  const link = cell.getByRole("link", { name: "Tentative · Friday launch notes" });
  await expect(link).toBeVisible();
  await expect(page.getByRole("button", { name: "Plan", exact: true })).toBeHidden();
  await cell.getByRole("button").first().click();
  await expect(
    page.getByTestId("calendar-day-view").getByRole("link", { name: /Tentative/ }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await link.click();
  await expect(page).toHaveURL(new RegExp(`#scratch-${id}$`));
  await expect(page.getByRole("textbox", { name: "Working note", exact: true })).toHaveValue(
    "Friday launch notes",
  );
  const posts = await request.get("/api/v1/publications?workspace_id=" + workspace.id, { headers });
  expect(await posts.json()).toEqual([]);
});

test("Voice examples keep multi-line published writing inside its row and select the whole post", async ({
  page,
  request,
}) => {
  const auth = await registerUser(request, `voice-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, auth.token, "Writing");
  await authenticatePage(page, auth.token);
  await page.addInitScript(() => localStorage.setItem("mode-watcher-mode", "dark"));
  await page.setViewportSize({ width: 1220, height: 755 });
  const writing = (index: number) =>
    `Studio update ${index}. We finished the first batch.\n\nIt took three weeks to find the right glaze.\n\nNow we can try a longer run.`;
  const items = Array.from({ length: 10 }, (_, i) => ({
    id: "post-" + i,
    workspace_id: workspace.id,
    source_text: writing(i),
    renditions: ["threads", "bluesky", "linkedin"].map((platform) => ({
      id: platform + i,
      platform,
      status: "published",
      account: { display_name: "Studio" },
      body: i === 0 && platform === "linkedin" ? "A longer LinkedIn version" : writing(i),
    })),
  }));
  await page.route("**/api/v1/publications?*", (route) => {
    if (new URL(route.request().url()).searchParams.get("activity_bucket") !== "published")
      return route.continue();
    return route.fulfill({ json: items, headers: { "X-Total-Count": String(items.length) } });
  });
  await page.goto("/voice-profiles");
  await page.getByRole("button", { name: "New voice", exact: true }).click();
  // The page's own quick setup offers the same button behind the panel.
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Choose from published posts" })
    .click();
  const first = page.getByRole("button", { name: /Studio update 0/ });
  await expect(first).toHaveCount(1);
  await expect(page.getByRole("button", { name: /A longer LinkedIn version/ })).toBeVisible();
  for (const width of [1220, 390]) {
    await page.setViewportSize({ width, height: 755 });
    const overflow = await first.evaluate((el) => ({
      vertical: el.scrollHeight - el.clientHeight,
      horizontal: el.scrollWidth - el.clientWidth,
    }));
    expect(overflow.vertical).toBeLessThanOrEqual(1);
    expect(overflow.horizontal).toBeLessThanOrEqual(1);
  }
  await page.getByRole("button", { name: /Studio update 9/ }).click();
  await expect(page.locator("#voice-example-0")).toHaveValue(writing(9));
});

test("working copy survives immediate refresh without turning a private note into a post", async ({
  page,
  request,
}) => {
  const auth = await registerUser(request, `recover-note-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, auth.token, "Notes");
  await authenticatePage(page, auth.token);
  await page.goto("/ideas");
  const input = page.getByRole("textbox", { name: "New note" });
  await input.fill("Something I learned writing docs");
  await input.press("Enter");
  await noteAction(page, page.locator("article:not([aria-busy])"), "Edit note");
  const draft = page.getByRole("textbox", { name: "Working note", exact: true });
  const text = "Our customers found the old help page first.";
  await draft.fill(text);
  await page.reload();

  await expect(draft).toHaveValue(text);
  await expect
    .poll(
      async () =>
        (
          await (
            await request.get("/api/v1/scratchpad?workspace_id=" + workspace.id, {
              headers: { Authorization: "Bearer " + auth.token },
            })
          ).json()
        ).items[0].text,
    )
    .toBe(text);
  const posts = await request.get("/api/v1/publications?workspace_id=" + workspace.id, {
    headers: { Authorization: "Bearer " + auth.token },
  });
  expect(await posts.json()).toEqual([]);
});

test("public comments and performance rows save as sources without overlapping results", async ({
  page,
  request,
}) => {
  test.setTimeout(80000);
  const auth = await registerUser(request, `source-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, auth.token, "Atelier");
  const account = randomUUID(),
    feedback = randomUUID();
  execute(`
    INSERT INTO social_accounts(id,workspace_id,slug,platform,account_id,account_username,access_token_encrypted,is_active) VALUES('${account}','${workspace.id}','${account}','bluesky','did:plc:sample','sample.bsky.social','\\x00',true);
    INSERT INTO account_features(social_account_id,workspace_id,feature,enabled,decided_at) VALUES('${account}','${workspace.id}','engagement',true,CURRENT_TIMESTAMP);
    INSERT INTO engagement_items(id,workspace_id,social_account_id,platform,remote_id,kind,body,author_name,can_reply,last_seen_at) VALUES('${feedback}','${workspace.id}','${account}','bluesky','${feedback}','comment','How much time did this save?','Alex',true,CURRENT_TIMESTAMP);
  `);
  await authenticatePage(page, auth.token);
  await page.route("**/api/v1/engagement/refresh", (r) =>
    r.fulfill({ json: { status: "queued", queued: 0, job_ids: [] } }),
  );
  await page.goto("/ideas");
  await page.goto("/inbox/engagement");
  await page.getByRole("button", { name: "More actions for Alex" }).click();
  await page.getByRole("menuitem", { name: "Save as reference" }).click();
  await page.getByText("View note", { exact: true }).click();
  await expect(page.getByText("What’s your version?")).toBeVisible();
  const adapt = page.getByRole("region", { name: "Write post", exact: true });
  await expect(adapt).toContainText("How much time did this save?");
  const post = "Exports now finish in 19 seconds.";
  await page.route("**/api/v1/account-features?**", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/v1/analytics?**", async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    data.accounts = [
      {
        id: account,
        platform: "bluesky",
        username: "sample",
        status: "ready",
        account_supported: true,
        content_supported: true,
        metrics: {},
        metric_metadata: {},
        follower_series: [],
        missing_account_scopes: [],
        missing_content_scopes: [],
      },
    ];
    data.content_total = 1;
    data.content = [
      {
        reference: { type: "openpost", rendition_id: randomUUID() },
        title: "Exports",
        excerpt: post,
        platform: "bluesky",
        username: "sample",
        published_at: new Date().toISOString(),
        status: "ready",
        metrics: {},
        metric_metadata: {},
        visibility: { value: 184 },
        engagement: 42,
      },
    ];
    await route.fulfill({ json: data });
  });
  await page.goto("/analytics");
  const row = page.getByTestId("analytics-highlight");
  const actions = row.getByRole("button", { name: /^Actions for/ });
  await expect(actions).toBeVisible();
  for (const width of [1340, 975, 390]) {
    await page.setViewportSize({ width, height: 820 });
    await row.scrollIntoViewIfNeeded();
    // The menu button hangs 8px into the gutter so its dots line up with the page edge.
    expect.soft(await row.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(8);
  }
  await actions.click();
  await page.getByRole("menuitem", { name: "Save as inspiration", exact: true }).click();
  await page.getByText("View note", { exact: true }).click();
  await expect(page.getByText("What’s your version?")).toBeVisible();
  await expect(adapt).toContainText(post);
  const result = await request.get("/api/v1/scratchpad?workspace_id=" + workspace.id, {
    headers: { Authorization: "Bearer " + auth.token },
  });
  expect((await result.json()).items).toMatchObject([
    { source_excerpt: post, source_author: "", text: "", draft_text: "" },
    { source_excerpt: "How much time did this save?", source_author: "", text: "", draft_text: "" },
  ]);
});
test("a late link preview preserves an excerpt pasted while it was loading", async ({
  page,
  request,
}) => {
  const auth = await registerUser(request, `preview-${randomUUID()}@example.com`);
  await createWorkspace(request, auth.token, "Studio");
  await authenticatePage(page, auth.token);
  let release!: () => void;
  const response = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/v1/link-previews?*", async (route) => {
    await response;
    await route.fulfill({ json: { title: "Late preview", description: "From the old link" } });
  });
  await page.goto("/ideas");
  const input = page.getByRole("textbox", { name: "New note" });
  // The card asks for the page's title as soon as the link is saved.
  const pending = page.waitForRequest((r) => r.url().includes("/link-previews?"));
  await input.fill("https://example.org/first");
  await input.press("Enter");
  await noteAction(page, page.locator("article:not([aria-busy])"), "Edit note");
  await page.getByRole("button", { name: "Get link preview" }).click();
  await pending;
  const excerpt = page.getByRole("textbox", { name: "Saved excerpt" });
  try {
    await excerpt.fill("The passage I chose");
  } finally {
    release();
  }
  await expect(page.getByRole("button", { name: "Save note", exact: true })).toBeEnabled();
  await expect(excerpt).toHaveValue("The passage I chose");
});

test("opening a linked post waits for edits to save and stays on a failed save", async ({
  page,
  request,
}) => {
  const auth = await registerUser(request, `navigate-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, auth.token, "Studio");
  const headers = { Authorization: "Bearer " + auth.token };
  const make = async (text: string) => {
    const row = await request.post("/api/v1/scratchpad", {
      headers,
      data: { workspace_id: workspace.id, text, draft_text: text },
    });
    expect(row.ok()).toBeTruthy();
    return row.json();
  };
  const linked = await make("Linked draft");
  const linkedPost = await request.post(`/api/v1/scratchpad/${linked.id}/draft`, {
    headers,
    data: { workspace_id: workspace.id, expected_revision: linked.revision },
  });
  expect(linkedPost.ok()).toBeTruthy();
  const open = await make("Still editing");
  await authenticatePage(page, auth.token);
  await page.goto("/ideas");
  await noteAction(page, page.locator("article").filter({ hasText: "Still editing" }), "Edit note");
  const draft = page.getByRole("textbox", { name: "Working note", exact: true });
  const link = page.getByRole("link", { name: "Posts", exact: true });
  await expect(link).toBeVisible();
  let changedElsewhere = true;
  await page.route("**/api/v1/scratchpad/" + open.id, (route) =>
    changedElsewhere
      ? route.fulfill({ status: 409, json: { detail: "This note changed." } })
      : route.continue(),
  );
  await draft.fill("Keep my new text");
  await link.click();
  await expect(draft).toHaveValue("Keep my new text");
  await expect(page.getByRole("button", { name: "Use the other version" })).toBeVisible();
  changedElsewhere = false;
  await link.click();
  await expect(page).toHaveURL(/\/(publications|calendar)/);
  expect(
    (
      await (
        await request.get("/api/v1/scratchpad?workspace_id=" + workspace.id, { headers })
      ).json()
    ).items,
  ).toContainEqual(expect.objectContaining({ id: open.id, text: "Keep my new text" }));
});

test("a note changed on another device keeps whichever version you choose", async ({
  page,
  request,
}) => {
  const auth = await registerUser(request, `two-devices-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, auth.token, "Studio");
  const headers = { Authorization: "Bearer " + auth.token };
  const created = await request.post("/api/v1/scratchpad", {
    headers,
    data: { workspace_id: workspace.id, text: "Kiln notes" },
  });
  expect(created.ok()).toBeTruthy();
  const note = await created.json();
  const saved = async () => {
    const list = await request.get("/api/v1/scratchpad?workspace_id=" + workspace.id, { headers });
    return (await list.json()).items.find((item: { id: string }) => item.id === note.id);
  };
  const writeElsewhere = async (text: string) => {
    const response = await request.put("/api/v1/scratchpad/" + note.id, {
      headers,
      data: {
        workspace_id: workspace.id,
        text,
        expected_revision: (await saved()).revision,
      },
    });
    expect(response.ok()).toBeTruthy();
  };
  await authenticatePage(page, auth.token);
  await page.goto("/ideas");
  await noteAction(page, page.locator("article"), "Edit note");
  const draft = page.getByRole("textbox", { name: "Working note", exact: true });
  await expect(draft).toHaveValue("Kiln notes");

  await writeElsewhere("From my phone");
  await draft.fill("From my desk");
  await page.getByRole("button", { name: "Keep mine" }).click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  expect((await saved()).text).toBe("From my desk");

  await writeElsewhere("From my phone again");
  await draft.fill("Never mind this one");
  await page.getByRole("button", { name: "Use the other version" }).click();
  await noteAction(page, page.locator("article"), "Edit note");
  await expect(draft).toHaveValue("From my phone again");
  expect((await saved()).text).toBe("From my phone again");
});

test("an invalid local URL cannot trap a saved note in the editor", async ({ page, request }) => {
  const auth = await registerUser(request, `delete-${randomUUID()}@example.com`);
  await createWorkspace(request, auth.token, "Studio");
  await authenticatePage(page, auth.token);
  await page.goto("/ideas");
  const input = page.getByRole("textbox", { name: "New note" });
  await input.fill("Delete this idea");
  await input.press("Enter");
  const click = (name: string) => page.getByRole("button", { name, exact: true }).click();
  await noteAction(page, page.locator("article:not([aria-busy])"), "Edit note");
  await page.getByRole("textbox", { name: "Saved link" }).fill("not-a-url");
  await click("Delete note");
  await click("Delete");
  await expect(page.getByText("Delete this idea", { exact: true })).toHaveCount(0);
  await expect(input).toBeVisible();
});

test("an adaptation saves an excerpt before focus leaves the field", async ({ page, request }) => {
  const auth = await registerUser(request, `excerpt-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, auth.token, "Studio");
  const headers = { Authorization: "Bearer " + auth.token };
  const saved = await request.post("/api/v1/scratchpad", {
    headers,
    data: { workspace_id: workspace.id, text: "", source_url: "https://example.com/essay" },
  });
  expect(saved.ok()).toBe(true);
  await authenticatePage(page, auth.token);
  await page.goto("/ideas");
  await page.getByRole("article").getByRole("button", { name: "Write post", exact: true }).click();
  const field = page.getByRole("textbox", { name: "Saved excerpt" });
  await field.fill("Start with a story.");
  await expect
    .poll(
      async () =>
        (
          await (
            await request.get("/api/v1/scratchpad?workspace_id=" + workspace.id, { headers })
          ).json()
        ).items[0].source_excerpt,
    )
    .toBe("Start with a story.");
  await expect(field).toBeFocused();
});

test("leaving while a note becomes a post keeps both the draft and the page you chose", async ({
  page,
  request,
}) => {
  const auth = await registerUser(request, `handoff-link-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, auth.token, "Atelier");
  await authenticatePage(page, auth.token);
  await page.goto("/ideas");
  const input = page.getByRole("textbox", { name: "New note" });
  await input.fill("Keep the writing");
  await input.press("Enter");
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/v1/publications", async (route) => {
    await wait;
    await route.continue();
  });
  const pending = page.waitForRequest(
    (r) => r.url().endsWith("/publications") && r.method() === "POST",
  );
  await page.getByRole("article").getByRole("button", { name: "Write post", exact: true }).click();
  await pending;
  try {
    await page.getByRole("link", { name: "Posts", exact: true }).click();
    await expect(page).toHaveURL(/\/publications$/);
  } finally {
    release();
  }
  await expect
    .poll(async () => {
      const posts = await request.get("/api/v1/publications?workspace_id=" + workspace.id, {
        headers: { Authorization: "Bearer " + auth.token },
      });
      return posts.json();
    })
    .toMatchObject([{ source_text: "Keep the writing", status: "draft" }]);
  await expect(page).toHaveURL(/\/publications$/);
});

test("Back from a dirty writer preserves Forward history", async ({ page, request }) => {
  const auth = await registerUser(request, `back-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, auth.token, "Atelier");
  await authenticatePage(page, auth.token);
  await page.goto("/publications");
  await page.locator('a[href="/ideas"]:visible').first().click();
  await expect(page).toHaveURL(/\/ideas$/);
  const input = page.getByRole("textbox", { name: "New note" });
  await input.fill("Initial idea");
  await input.press("Enter");
  await noteAction(page, page.locator("article:not([aria-busy])"), "Edit note");
  const draft = page.getByRole("textbox", { name: "Working note", exact: true });
  await draft.fill("Newer words");
  await page.evaluate(() => history.back());
  await expect(page).toHaveURL(/\/publications$/);
  // The URL changes during the cancelled Back, before the saved navigation completes.
  await expect(page.getByRole("heading", { name: "Posts", exact: true })).toBeVisible();
  const notes = await request.get("/api/v1/scratchpad?workspace_id=" + workspace.id, {
    headers: { Authorization: "Bearer " + auth.token },
  });
  expect((await notes.json()).items).toMatchObject([{ text: "Newer words" }]);
  await page.evaluate(() => history.forward());
  await expect(page).toHaveURL(/\/ideas$/);
  await expect(draft).toHaveValue("Newer words");
});

test("View note survives a failed Scratchpad load", async ({ page, request }) => {
  const auth = await registerUser(request, `view-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, auth.token, "Studio");
  const headers = { Authorization: "Bearer " + auth.token };
  const response = await request.post("/api/v1/scratchpad", {
    headers,
    data: { workspace_id: workspace.id, text: "", source_excerpt: "Saved example" },
  });
  expect(response.ok()).toBe(true);
  const note = await response.json();
  await authenticatePage(page, auth.token);
  let notesDown = true;
  await page.route("**/api/v1/scratchpad?*", (r) =>
    notesDown
      ? r.fulfill({ status: 400, json: { detail: "Could not load notes." } })
      : r.continue(),
  );
  await page.goto("/ideas#scratch-" + note.id);
  const retry = page.getByRole("button", { name: "Try again", exact: true });
  await expect(retry).toBeVisible({ timeout: 15000 });
  notesDown = false;
  await retry.click();
  await expect(page.getByRole("region", { name: "Write post", exact: true })).toContainText(
    "Saved example",
  );
});

for (const action of ["deletion", "adaptation"] as const) {
  test(
    "an in-flight " + action + " locks the source and a failed request restores editing",
    async ({ page, request }) => {
      const auth = await registerUser(request, `source-lock-${randomUUID()}@example.com`);
      const workspace = await createWorkspace(request, auth.token, "Atelier");
      const headers = { Authorization: "Bearer " + auth.token };
      const path = "/api/v1/scratchpad";
      const saved = await request.post(path, {
        headers,
        data: { workspace_id: workspace.id, text: "", source_url: "https://example.com/essay" },
      });
      expect(saved.ok()).toBe(true);
      const note = await saved.json();
      await authenticatePage(page, auth.token);
      await page.goto("/ideas");
      const button = (name: string) => page.getByRole("button", { name, exact: true });
      const field = (name: string) => page.getByRole("textbox", { name, exact: true });
      const deleting = action === "deletion";
      if (deleting) await noteAction(page, page.locator("article"), "Edit note");
      else await page.locator("article").getByRole("button", { name: "Write post" }).click();
      let release!: () => void;
      const wait = new Promise<void>((resolve) => {
        release = resolve;
      });
      const method = deleting ? "DELETE" : "POST";
      const pathPattern = deleting
        ? "**/api/v1/scratchpad/" + note.id + "?*"
        : "**/api/v1/scratchpad";
      await page.route(pathPattern, async (route) => {
        await wait;
        await route.fulfill({ status: 503, json: { detail: "Try later." } });
      });
      const pending = page.waitForRequest((r) => r.url().includes(path) && r.method() === method);
      if (deleting) {
        await field("Working note").fill("Recent edits");
        await button("Delete note").click();
        await button("Delete").click();
      } else {
        await field("Add your take").fill("My version");
        await button("Continue").click();
      }
      await pending;
      try {
        await expect.soft(field("Saved excerpt")).toBeDisabled({ timeout: 1500 });
        await expect.soft(button("Get link preview")).toBeDisabled({ timeout: 1500 });
      } finally {
        release();
      }
      if (deleting) await button("Cancel").click();
      await expect(field("Saved excerpt")).toBeEditable();
      await expect(button("Get link preview")).toBeEnabled();
      if (deleting) {
        await expect
          .poll(
            async () =>
              (
                await (
                  await request.get(path + "?workspace_id=" + workspace.id, { headers })
                ).json()
              ).items[0].text,
          )
          .toBe("Recent edits");
      }
    },
  );
}

test("notes save in the order typed, keep failed ones to retry, and undo a delete", async ({
  page,
  request,
}) => {
  const auth = await registerUser(request, `rapid-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, auth.token, "Studio");
  await authenticatePage(page, auth.token);
  await page.goto("/ideas");
  const input = page.getByRole("textbox", { name: "New note" });
  let refused = false;
  await page.route("**/api/v1/scratchpad", (route) => {
    if (refused) return route.continue();
    refused = true;
    return route.fulfill({ status: 503, json: { detail: "Try later." } });
  });
  await input.fill("Kept through a failure");
  await input.press("Enter");
  await expect(input).toHaveValue("");
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await input.fill("Straight after");
  await input.press("Enter");
  const saved = page.locator("article:not([aria-busy])");
  await expect(saved).toHaveCount(2);
  await noteAction(page, saved.filter({ hasText: "Straight after" }), "Delete note");
  await expect(saved).toHaveCount(1);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(saved).toHaveCount(2);
  const list = await request.get("/api/v1/scratchpad?workspace_id=" + workspace.id, {
    headers: { Authorization: "Bearer " + auth.token },
  });
  expect((await list.json()).items.map((n: { text: string }) => n.text).sort()).toEqual([
    "Kept through a failure",
    "Straight after",
  ]);
});

test("a note saves from another page without leaving it", async ({ page, request }) => {
  const auth = await registerUser(request, `quick-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, auth.token, "Studio");
  await authenticatePage(page, auth.token);
  await page.goto("/media");
  await expect(page.getByRole("heading", { name: "Media", exact: true })).toBeVisible();
  await page.keyboard.press("Control+k");
  await page.getByTestId("command-palette-input").fill("New note");
  await page.keyboard.press("Enter");
  const field = page.getByTestId("quick-note").getByRole("textbox");
  await field.fill("Thought of this in Media");
  await field.press("Enter");
  await expect(page.getByTestId("quick-note")).toBeHidden();
  await expect(page).toHaveURL(/\/media/);
  const list = await request.get("/api/v1/scratchpad?workspace_id=" + workspace.id, {
    headers: { Authorization: "Bearer " + auth.token },
  });
  expect((await list.json()).items).toMatchObject([{ text: "Thought of this in Media" }]);
});

test("the notice about finished ideas opens them on a device that never asked for them", async ({
  page,
  request,
}) => {
  const auth = await registerUser(request, `ideas-notice-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, auth.token, "Studio");
  await authenticatePage(page, auth.token);
  await page.route("**/api/v1/publication-opportunities/discover/run-7", (route) =>
    route.fulfill({
      json: {
        id: "run-7",
        workspace_id: workspace.id,
        state: "ready",
        revision: 2,
        result: {
          model: "test",
          generated_at: "2026-12-23T20:00:00Z",
          opportunities: [
            {
              id: "opportunity-1",
              title: "The second chair",
              why_it_fits: "Your own work",
              why_now: "Any day",
              hook: "The first chair took six months.",
            },
          ],
        },
        created_at: "2026-12-23T20:00:00Z",
        updated_at: "2026-12-23T20:00:27Z",
      },
    }),
  );
  await page.goto("/ideas?ideas=run-7");
  const ideas = page.getByRole("region", { name: "Suggested ideas" });
  await expect(ideas).toContainText("The first chair took six months.");
  await expect(page).toHaveURL(/\/ideas$/);
  await page.reload();
  await expect(ideas).toContainText("The second chair");
  await ideas.getByRole("button", { name: "Close", exact: true }).click();
  await expect(ideas).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("textbox", { name: "New note" })).toBeVisible();
  await expect(ideas).toHaveCount(0);
});
