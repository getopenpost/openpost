import { execute } from "./database";
import { randomUUID } from "node:crypto";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { authenticatePage, createPublication, createWorkspace, registerUser } from "./helpers";

test.use({ serviceWorkers: "block" });

/** Opens a note's menu and picks an action, as the "…" on its card does. */
async function noteAction(page: Page, note: Locator, action: string) {
  await note.hover();
  await note.getByRole("button", { name: /^Actions for/ }).click();
  await page.getByRole("menuitem", { name: action, exact: true }).click();
}
/** Opens the capture field's text as a draft and asks for a rewrite there. */
async function writeLikeMe(page: Page) {
  await page.locator("form").getByRole("button", { name: "Write post", exact: true }).click();
  await page.getByRole("button", { name: "Write like me", exact: true }).click();
}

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
  await expect(page.locator("[data-scratch-day]")).toHaveCount(7, { timeout: 15000 });
  const input = page.getByRole("textbox", { name: "Add to Scratchpad" });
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
  await page.getByRole("button", { name: "The seventh glaze test worked.", exact: true }).click();
  const brief = page.getByRole("textbox", { name: "Draft text", exact: true });
  await expect(brief).toHaveValue("The seventh glaze test worked.");
  await expect(page.getByRole("region", { name: "Draft text" })).toContainText("six months");
  await expect(brief).not.toHaveValue(/six months|chair/);
  await brief.press("Escape");
  await noteAction(page, note, "Plan");
  await page.locator("[data-scratch-day]").nth(2).click();
  await expect(page.locator("[data-scratch-day]").nth(2)).toContainText("The seventh");
  drafts = page.waitForResponse(
    (r) => r.url().includes("/publications?") && r.url().includes("status=draft"),
  );
  await page.reload();
  await expect(page.locator("[data-scratch-day]").nth(2)).toContainText("The seventh");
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
  await expect(page.getByRole("textbox", { name: "Draft text", exact: true })).toBeVisible();
  await page
    .getByRole("textbox", { name: "Draft text", exact: true })
    .fill("Here are the first six attempts.");
  await page.getByRole("button", { name: "Create draft", exact: true }).click();
  await expect(page).toHaveURL(/\/publications\/[0-9a-f-]+$/);
  const posts = await request.get(
    "/api/v1/publications?workspace_id=" + workspace.id + "&status=draft",
    { headers: { Authorization: "Bearer " + auth.token } },
  );
  expect(await posts.json()).toMatchObject([
    { source_text: "Here are the first six attempts.", status: "draft" },
  ]);
  await page.goto("/ideas");
  await expect(page.getByRole("link", { name: "example.org" })).toBeVisible();
  const made = page.locator("article").filter({ hasText: "Here are the first six attempts." });
  await expect(made).toHaveCount(0);
  await page.getByRole("button", { name: "Drafts", exact: true }).click();
  await expect(made).toHaveCount(1);
  await expect(made.getByRole("link", { name: "Open post", exact: true })).toBeVisible();
});
test("Calendar puts an undated idea on a day and opens the same note in Create", async ({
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
  await expect(page.getByRole("textbox", { name: "Draft text", exact: true })).toHaveValue(
    "Friday launch notes",
  );
  const posts = await request.get("/api/v1/publications?workspace_id=" + workspace.id, { headers });
  expect(await posts.json()).toEqual([]);
});

test("Weekly plan leaves Friday's scheduled post and saved excerpts alone", async ({
  page,
  request,
}) => {
  await page.clock.setFixedTime(new Date("2026-09-14T12:00:00Z"));
  const auth = await registerUser(request, `week-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, auth.token, "Studio");
  const headers = { Authorization: "Bearer " + auth.token };
  const post = await createPublication(request, auth.token, workspace.id, "Friday release");
  const linked = await request.post("/api/v1/scratchpad/drafts/" + post.id, {
    headers,
    data: { workspace_id: workspace.id, planned_date: "2026-09-15" },
  });
  expect(linked.ok()).toBe(true);
  for (const text of ["Launch notes", "Behind the scenes"]) {
    const source = await request.post("/api/v1/scratchpad", {
      headers,
      data: { workspace_id: workspace.id, text },
    });
    expect(source.ok()).toBe(true);
  }
  await authenticatePage(page, auth.token);
  await page.goto("/ideate");
  const input = page.getByRole("textbox", { name: "Add to Scratchpad" });
  await input.fill("My first chair took six months.");
  await input.press("Enter");
  const quoted = page.locator("article:not([aria-busy])").filter({ hasText: "My first chair" });
  await noteAction(page, quoted, "Save as inspiration");
  await page.getByRole("button", { name: "Sources", exact: true }).click();
  await noteAction(page, quoted, "Edit note");
  await page.getByRole("textbox", { name: "Original author" }).fill("Mia Lane");
  await page.getByRole("button", { name: "Save note" }).click();
  await expect(page.getByText("Mia Lane")).toBeVisible();
  const notes = async () =>
    (
      await (
        await request.get("/api/v1/scratchpad?workspace_id=" + workspace.id, { headers })
      ).json()
    ).items;
  expect(await notes()).toContainEqual(
    expect.objectContaining({
      text: "",
      source_author: "Mia Lane",
      source_excerpt: "My first chair took six months.",
    }),
  );
  // The calendar sees a schedule made after the draft list loaded.
  execute(
    `UPDATE publications SET status='scheduled', scheduled_at='2026-09-18 15:00:00+00:00' WHERE id='${post.id}'`,
  );
  await page.getByRole("button", { name: "Week", exact: true }).click();
  await expect(
    page.locator("[data-scratch-day]").filter({ hasText: "Friday release" }),
  ).toHaveCount(1);
  await page.getByRole("button", { name: "Plan week", exact: true }).click();
  const choices = page.locator("input[type=date]:visible");
  await expect(choices).toHaveCount(2);
  await expect(choices.nth(0)).toHaveValue("2026-09-14");
  await expect(choices.nth(1)).toHaveValue("2026-09-16");
  await page.getByRole("button", { name: "Remove", exact: true }).first().click();
  await expect(choices).toHaveCount(1);
  await page.getByRole("button", { name: "Keep plan" }).click();
  await expect(page.getByRole("button", { name: "Undo plan" })).toBeVisible();
  expect(await notes()).toContainEqual(expect.objectContaining({ planned_date: "2026-09-16" }));
  await page.getByRole("button", { name: "Undo plan" }).click();
  await expect(page.getByRole("button", { name: "Undo plan" })).toBeHidden();
  expect((await notes()).filter((n: { planned_date: string }) => n.planned_date)).toMatchObject([
    { publication_id: post.id, planned_date: "2026-09-15" },
  ]);
  const posts = await request.get("/api/v1/publications?workspace_id=" + workspace.id, { headers });
  expect(await posts.json()).toMatchObject([
    { id: post.id, status: "scheduled", scheduled_at: expect.stringMatching(/^2026-09-18T15:00/) },
  ]);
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
  const input = page.getByRole("textbox", { name: "Add to Scratchpad" });
  await input.fill("Something I learned writing docs");
  await input.press("Enter");
  const start = page.getByRole("article").getByRole("button", { name: "Write post", exact: true });
  await start.click();
  const draft = page.getByRole("textbox", { name: "Draft text", exact: true });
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
        ).items[0].draft_text,
    )
    .toBe(text);
  const posts = await request.get("/api/v1/publications?workspace_id=" + workspace.id, {
    headers: { Authorization: "Bearer " + auth.token },
  });
  expect(await posts.json()).toEqual([]);
});

test("write before connecting an account, compare suggestions, keep or undo without posting", async ({
  page,
  request,
}) => {
  const auth = await registerUser(request, `author-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, auth.token, "Notes");
  await authenticatePage(page, auth.token);
  const sent: unknown[] = [];
  await page.route("**/api/v1/scratchpad/suggest", async (route) => {
    sent.push(route.request().postDataJSON());
    await route.fulfill({
      json: { text: "Two runs. 41 seconds before, 19 seconds after.", example_count: 0 },
    });
  });
  await page.goto("/ideas");
  const input = page.getByRole("textbox", { name: "Add to Scratchpad" });
  const original = "I timed the same export twice. 41s before and 19s after.";
  await input.fill(original);
  await writeLikeMe(page);
  const draft = page.getByRole("textbox", { name: "Draft text", exact: true });
  await expect(page.getByText("Suggested edit", { exact: true })).toBeVisible();
  await expect(draft).toHaveValue(original);
  expect(sent).toMatchObject([{ mode: "write", text: original, workspace_id: workspace.id }]);
  await page.getByRole("button", { name: "Keep edit", exact: true }).click();
  await expect(draft).toHaveValue("Two runs. 41 seconds before, 19 seconds after.");
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(draft).toHaveValue(original);
  await page.getByRole("button", { name: "Shorten", exact: true }).click();
  await page.getByRole("button", { name: "Dismiss", exact: true }).click();
  await expect(draft).toHaveValue(original);
});

test("undoing a week keeps a draft that another editor moved", async ({ page, request }) => {
  await page.clock.setFixedTime(new Date("2026-09-14T12:00:00Z"));
  const auth = await registerUser(request, `week-draft-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, auth.token, "Studio");
  const headers = { Authorization: "Bearer " + auth.token };
  const draft = await createPublication(request, auth.token, workspace.id, "Pricing news");
  await authenticatePage(page, auth.token);
  await page.route("**/api/v1/scratchpad/drafts/" + draft.id, async (route) => {
    const response = await route.fetch();
    const linked = await response.json();
    // An editor moved the new plan before our list refreshed.
    const move = await request.put("/api/v1/scratchpad/plan", {
      headers,
      data: {
        workspace_id: workspace.id,
        items: [{ id: linked.id, expected_revision: linked.revision, planned_date: "2026-09-18" }],
      },
    });
    expect(move.ok()).toBe(true);
    await route.fulfill({ response });
  });
  await page.goto("/ideas");
  const click = (name: string) => page.getByRole("button", { name, exact: true }).click();
  await click("Week");
  await click("Plan week");
  await click("Keep plan");
  const later = page.locator("[data-scratch-day]").filter({ hasText: "Pricing news" });
  await expect(later).toContainText("18");
  const undo = page.waitForResponse(
    (r) => r.url().endsWith("/scratchpad/plan") && r.request().method() === "PUT",
  );
  await click("Undo plan");
  expect((await undo).status()).toBe(409);
  await expect(later).toContainText("18");
});

test("teach the default voice from a sample and a reviewed rewrite in Create", async ({
  page,
  request,
}) => {
  const auth = await registerUser(request, `teach-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, auth.token, "Studio");
  const headers = { Authorization: "Bearer " + auth.token };
  const profiles = async () =>
    (await request.get("/api/v1/voice-profiles?workspace_id=" + workspace.id, { headers })).json();
  const [original] = await profiles();
  expect(original.is_default).toBe(true);
  await authenticatePage(page, auth.token);
  await page.goto("/voice-profiles");
  const sample = "I spent Tuesday timing our exports. The bottleneck was a single query.";
  await page.getByLabel("Your post", { exact: true }).fill(sample);
  const click = (name: string) => page.getByRole("button", { name, exact: true }).click();
  await click("Save to voice");
  await expect(page.getByText("1 example", { exact: true })).toBeVisible();
  const generated = "Exports are now twice as fast.";
  await page.route("**/api/v1/scratchpad/suggest", (route) =>
    route.fulfill({
      json: {
        text: generated,
        voice_profile_id: original.id,
        voice_name: original.name,
        example_count: 1,
      },
    }),
  );
  await page.goto("/ideas");
  await page.getByRole("textbox", { name: "Add to Scratchpad" }).fill("It took 20s, now 10s");
  await writeLikeMe(page);
  await click("Keep edit");
  const preferred = "Exports took 20 seconds. Today they take 10.";
  await page.getByRole("textbox", { name: "Draft text", exact: true }).fill(preferred);
  await click("Remember this edit");
  await click("Save to voice");
  await expect.poll(profiles).toMatchObject([
    {
      id: original.id,
      is_default: true,
      assigned_account_ids: original.assigned_account_ids,
      definition: {
        examples: [{ text: sample }],
        corrections: [{ original: generated, preferred }],
      },
    },
  ]);
});

test("typing during a slow suggestion leaves the newer draft in place", async ({
  page,
  request,
}) => {
  const auth = await registerUser(request, `typing-${randomUUID()}@example.com`);
  await createWorkspace(request, auth.token, "Studio");
  await authenticatePage(page, auth.token);
  let release!: () => void;
  const response = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/v1/scratchpad/suggest", async (route) => {
    await response;
    await route.fulfill({ json: { text: "An outdated suggestion", example_count: 0 } });
  });
  await page.goto("/ideas");
  await page.getByRole("textbox", { name: "Add to Scratchpad" }).fill("Today's release");
  const pending = page.waitForRequest((r) => r.url().endsWith("/scratchpad/suggest"));
  await writeLikeMe(page);
  await pending;
  const draft = page.getByRole("textbox", { name: "Draft text", exact: true });
  try {
    await expect(draft).toBeEditable();
    await draft.fill("The export now takes 19 seconds.");
  } finally {
    release();
  }
  await expect(page.getByRole("button", { name: "Shorten", exact: true })).toBeEnabled();
  await expect(page.getByText("An outdated suggestion")).toHaveCount(0);
  await expect(draft).toHaveValue("The export now takes 19 seconds.");
  await draft.clear();
  await expect(page.getByRole("button", { name: "Write like me", exact: true })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Shorten", exact: true })).toBeDisabled();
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
  await page.getByRole("button", { name: "Week", exact: true }).click();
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
  const row = page.getByTestId("analytics-content-row");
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
  const input = page.getByRole("textbox", { name: "Add to Scratchpad" });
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
  await page
    .locator("article")
    .filter({ hasText: "Still editing" })
    .getByRole("button", { name: "Write post", exact: true })
    .click();
  const draft = page.getByRole("textbox", { name: "Draft text", exact: true });
  const link = page.getByRole("link", { name: "Posts", exact: true });
  await expect(link).toBeVisible();
  const url = "**/api/v1/scratchpad/" + open.id;
  await page.route(url, (route) =>
    route.fulfill({ status: 409, json: { detail: "This note changed." } }),
  );
  await draft.fill("Keep my new text");
  await link.click();
  await expect(draft).toHaveValue("Keep my new text");
  await expect(page.getByRole("button", { name: "Discard local edits" })).toBeVisible();
  await page.unroute(url);
  await link.click();
  await expect(page).toHaveURL(/\/(publications|calendar)/);
  expect(
    (
      await (
        await request.get("/api/v1/scratchpad?workspace_id=" + workspace.id, { headers })
      ).json()
    ).items,
  ).toContainEqual(expect.objectContaining({ id: open.id, draft_text: "Keep my new text" }));
});

test("saving a draft locks suggested edits until the handoff finishes", async ({
  page,
  request,
}) => {
  const auth = await registerUser(request, `handoff-${randomUUID()}@example.com`);
  await createWorkspace(request, auth.token, "Studio");
  await authenticatePage(page, auth.token);
  await page.route("**/api/v1/scratchpad/suggest", (route) =>
    route.fulfill({ json: { text: "One small change.", example_count: 0 } }),
  );
  await page.goto("/ideas");
  await page.getByRole("textbox", { name: "Add to Scratchpad" }).fill("I made one change.");
  await writeLikeMe(page);
  const keep = page.getByRole("button", { name: "Keep edit", exact: true });
  const undo = page.getByRole("button", { name: "Undo", exact: true });
  await expect(keep).toBeVisible();
  for (const action of [keep, undo]) {
    let release!: () => void;
    const response = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      "**/api/v1/publications",
      async (route) => {
        await response;
        await route.fulfill({ status: 409, json: { detail: "Try saving again." } });
      },
      { times: 1 },
    );
    const pending = page.waitForRequest(
      (r) => r.url().endsWith("/publications") && r.method() === "POST",
    );
    await page.getByRole("button", { name: "Create draft", exact: true }).click();
    await pending;
    try {
      await expect(action).toBeDisabled({ timeout: 1500 });
      await page.getByRole("link", { name: "Posts", exact: true }).click();
    } finally {
      release();
    }
    await expect(action).toBeEnabled();
    await action.click();
  }
});

test("undo covers the whole week after a partial plan is retried", async ({ page, request }) => {
  await page.clock.setFixedTime(new Date("2026-09-14T12:00:00Z"));
  const auth = await registerUser(request, `partial-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, auth.token, "Studio");
  const draft = await createPublication(request, auth.token, workspace.id, "Pricing news");
  const headers = { Authorization: "Bearer " + auth.token };
  await request.post("/api/v1/scratchpad", {
    headers,
    data: { workspace_id: workspace.id, text: "Export results" },
  });
  await authenticatePage(page, auth.token);
  await page.route(
    "**/api/v1/scratchpad/drafts/" + draft.id,
    (route) => route.fulfill({ status: 503, json: { detail: "Try later" } }),
    { times: 1 },
  );
  await page.goto("/ideas");
  const click = (name: string) => page.getByRole("button", { name, exact: true }).click();
  await click("Week");
  await click("Plan week");
  await click("Keep plan");
  await expect(page.getByText("Some days were planned.", { exact: false })).toBeVisible();
  await click("Keep plan");
  const undo = page.waitForResponse(
    (r) => r.url().endsWith("/scratchpad/plan") && r.request().method() === "PUT",
  );
  await click("Undo plan");
  expect((await undo).ok()).toBe(true);
  const list = await request.get("/api/v1/scratchpad?workspace_id=" + workspace.id, { headers });
  expect((await list.json()).items.map((n: { planned_date: string }) => n.planned_date)).toEqual([
    "",
    "",
  ]);
});

test("an invalid local URL cannot trap a saved note in the editor", async ({ page, request }) => {
  const auth = await registerUser(request, `delete-${randomUUID()}@example.com`);
  await createWorkspace(request, auth.token, "Studio");
  await authenticatePage(page, auth.token);
  await page.goto("/ideas");
  const input = page.getByRole("textbox", { name: "Add to Scratchpad" });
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

test("a slow capture never replaces the writer opened afterwards", async ({ page, request }) => {
  const auth = await registerUser(request, `capture-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, auth.token, "Studio");
  await request.post("/api/v1/scratchpad", {
    headers: { Authorization: "Bearer " + auth.token },
    data: { workspace_id: workspace.id, text: "Existing note" },
  });
  await authenticatePage(page, auth.token);
  await page.goto("/ideas");
  const start = page.getByRole("article").getByRole("button", { name: "Write post", exact: true });
  await expect(start).toBeVisible();
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/v1/scratchpad", async (route) => {
    await wait;
    await route.continue();
  });
  const pending = page.waitForRequest(
    (r) => r.url().endsWith("/scratchpad") && r.method() === "POST",
  );
  await page.getByRole("textbox", { name: "Add to Scratchpad" }).fill("Slow note");
  await page.locator("form").getByRole("button", { name: "Write post", exact: true }).click();
  await pending;
  const editor = page.getByRole("textbox", { name: "Draft text", exact: true });
  try {
    await start.click();
    await editor.fill("Keep editing this one");
  } finally {
    release();
  }
  await expect(page.getByRole("button", { name: "Resume draft", exact: true })).toBeVisible();
  await expect(editor).toHaveValue("Keep editing this one");
});

test("quick voice setup keeps a pending example after saving in the full editor", async ({
  page,
  request,
}) => {
  const auth = await registerUser(request, `voice-resume-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, auth.token, "Studio");
  const profiles = async () =>
    (
      await request.get("/api/v1/voice-profiles?workspace_id=" + workspace.id, {
        headers: { Authorization: "Bearer " + auth.token },
      })
    ).json();
  const [original] = await profiles();
  await authenticatePage(page, auth.token);
  await page.goto("/voice-profiles");
  const pending = "I spent the morning fixing our exports.";
  const detailed = "Three clicks became one.";
  const field = page.getByLabel("Your post", { exact: true });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await field.fill(pending);
  await button("Set up in detail").click();
  await button("Add an example").click();
  await page.getByLabel("Example 1", { exact: true }).fill(detailed);
  await button("Save").click();
  await expect(field).toHaveValue(pending);
  await expect
    .poll(profiles)
    .toMatchObject([{ id: original.id, definition: { examples: [{ text: detailed }] } }]);
  await button("Save to voice").click();
  await expect
    .poll(profiles)
    .toMatchObject([
      { id: original.id, definition: { examples: [{ text: detailed }, { text: pending }] } },
    ]);
  await expect(field).toBeHidden();
});

test("quick voice setup can be dismissed after creating a separate voice", async ({
  page,
  request,
}) => {
  const auth = await registerUser(request, `voice-cancel-${randomUUID()}@example.com`);
  await createWorkspace(request, auth.token, "Studio");
  await authenticatePage(page, auth.token);
  await page.goto("/voice-profiles");
  const field = page.getByLabel("Your post", { exact: true });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await field.fill("Work in progress");
  await button("New voice").click();
  await page
    .getByRole("dialog")
    .getByRole("textbox", { name: "Name", exact: true })
    .fill("Personal");
  await button("Create voice").click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(field).toHaveValue("Work in progress");
  await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveAttribute(
    "placeholder",
    "Studio",
  );
  await button("Cancel").click();
  await expect(field).toBeHidden();
  await expect(page.getByRole("button", { name: /Personal/ })).toBeVisible();
});

test("quick voice setup preserves another writer's example on retry", async ({ page, request }) => {
  const auth = await registerUser(request, `voice-conflict-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, auth.token, "Atelier");
  const headers = { Authorization: "Bearer " + auth.token };
  const profiles = async () =>
    (await request.get("/api/v1/voice-profiles?workspace_id=" + workspace.id, { headers })).json();
  const [original] = await profiles();
  await authenticatePage(page, auth.token);
  await page.goto("/voice-profiles");
  const field = page.getByLabel("Your post", { exact: true });
  const mine = "I spent Tuesday timing our exports.";
  const theirs = "It started with a customer question.";
  await field.fill(mine);
  const update = await request.put("/api/v1/voice-profiles/" + original.id, {
    headers,
    data: {
      workspace_id: workspace.id,
      name: original.name,
      expected_revision: original.revision,
      definition: { ...original.definition, examples: [{ text: theirs, why_it_fits: "" }] },
    },
  });
  expect(update.ok()).toBe(true);
  const save = page.getByRole("button", { name: "Save to voice", exact: true });
  await save.click();
  await expect(page.getByText(/This voice changed elsewhere/)).toBeVisible();
  await expect(field).toHaveValue(mine);
  await save.click();
  await expect
    .poll(profiles)
    .toMatchObject([
      { id: original.id, definition: { examples: [{ text: theirs }, { text: mine }] } },
    ]);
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

test("a link clicked during draft handoff opens after the draft is saved", async ({
  page,
  request,
}) => {
  const auth = await registerUser(request, `handoff-link-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, auth.token, "Atelier");
  await authenticatePage(page, auth.token);
  await page.goto("/ideate");
  const input = page.getByRole("textbox", { name: "Add to Scratchpad" });
  await input.fill("Keep the writing");
  await input.press("Enter");
  await page.getByRole("article").getByRole("button", { name: "Write post", exact: true }).click();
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
  await page.getByRole("button", { name: "Create draft", exact: true }).click();
  await pending;
  try {
    await page.getByRole("link", { name: "Posts", exact: true }).click();
    await expect(page).toHaveURL(/\/ideate$/);
  } finally {
    release();
  }
  await expect(page).toHaveURL(/\/publications$/);
  const posts = await request.get("/api/v1/publications?workspace_id=" + workspace.id, {
    headers: { Authorization: "Bearer " + auth.token },
  });
  expect(await posts.json()).toMatchObject([{ source_text: "Keep the writing", status: "draft" }]);
});

test("Back from a dirty writer preserves Forward history", async ({ page, request }) => {
  const auth = await registerUser(request, `back-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, auth.token, "Atelier");
  await authenticatePage(page, auth.token);
  await page.goto("/publications");
  await page.locator('a[href="/ideate"]:visible').first().click();
  await expect(page).toHaveURL(/\/ideate$/);
  const input = page.getByRole("textbox", { name: "Add to Scratchpad" });
  await input.fill("Initial idea");
  await input.press("Enter");
  await page.getByRole("article").getByRole("button", { name: "Write post", exact: true }).click();
  const draft = page.getByRole("textbox", { name: "Draft text", exact: true });
  await draft.fill("Newer words");
  await page.evaluate(() => history.back());
  await expect(page).toHaveURL(/\/publications$/);
  // The URL changes during the cancelled Back, before the saved navigation completes.
  await expect(page.getByRole("heading", { name: "Posts", exact: true })).toBeVisible();
  const notes = await request.get("/api/v1/scratchpad?workspace_id=" + workspace.id, {
    headers: { Authorization: "Bearer " + auth.token },
  });
  expect((await notes.json()).items).toMatchObject([{ draft_text: "Newer words" }]);
  await page.evaluate(() => history.forward());
  await expect(page).toHaveURL(/\/ideate$/);
  await expect(draft).toHaveValue("Newer words");
});

for (const conflict of ["full", "deleted"] as const) {
  test("quick voice setup recovers when the voice is " + conflict, async ({ page, request }) => {
    const auth = await registerUser(request, `voice-${conflict}-${randomUUID()}@example.com`);
    const workspace = await createWorkspace(request, auth.token, "Atelier");
    const headers = { Authorization: "Bearer " + auth.token };
    const path = "/api/v1/voice-profiles";
    const profiles = async () =>
      (await request.get(path + "?workspace_id=" + workspace.id, { headers })).json();
    const [original] = await profiles();
    await authenticatePage(page, auth.token);
    await page.goto("/voice-profiles");
    const field = page.getByLabel("Your post", { exact: true });
    const mine = "We improved our exports.";
    await field.fill(mine);
    const save = page.getByRole("button", { name: "Save to voice", exact: true });
    const examples = Array.from({ length: 20 }, (_, i) => ({ text: "Example number " + (i + 1) }));
    if (conflict === "full") {
      const update = await request.put(path + "/" + original.id, {
        headers,
        data: {
          workspace_id: workspace.id,
          name: original.name,
          expected_revision: original.revision,
          definition: { ...original.definition, examples },
        },
      });
      expect(update.ok()).toBe(true);
      await save.click();
      await expect(page.getByText(/already has 20 examples/)).toBeVisible();
      await expect(save).toBeDisabled();
      await expect(field).toHaveValue(mine);
      await page.getByRole("button", { name: "Manage examples" }).click();
      await page.getByRole("button", { name: "Remove example 1", exact: true }).click();
      await page.getByRole("button", { name: "Save", exact: true }).click();
    } else {
      await page.getByRole("textbox", { name: "Name", exact: true }).fill("Personal voice");
      const created = await request.post(path, {
        headers,
        data: {
          workspace_id: workspace.id,
          name: "Studio voice",
          is_default: true,
          definition: {},
        },
      });
      expect(created.ok()).toBe(true);
      const current = (await profiles()).find((v: { id: string }) => v.id === original.id);
      // Remove the original after the stale save conflicts but before the recovery read.
      await page.route(
        "**/api/v1/voice-profiles?*",
        async (route) => {
          const removed = await request.delete(path + "/" + original.id, {
            headers,
            params: {
              workspace_id: workspace.id,
              expected_revision: current.revision,
              confirm: true,
            },
          });
          expect(removed.ok()).toBe(true);
          await route.continue();
        },
        { times: 1 },
      );
      const conflictResult = page.waitForResponse(
        (response) => response.url().includes(path) && response.request().method() === "PUT",
      );
      await save.click();
      expect((await conflictResult).status()).toBe(409);
      await expect(page.getByText(/voice was deleted/)).toBeVisible();
      await expect(field).toHaveValue(mine);
      await page.getByRole("button", { name: "Use Studio voice", exact: true }).click();
    }
    await expect(field).toHaveValue(mine);
    await save.click();
    await expect.poll(profiles).toMatchObject([
      {
        name: conflict === "full" ? original.name : "Studio voice",
        definition: {
          examples: [...(conflict === "full" ? examples.slice(1) : []), { text: mine }],
        },
      },
    ]);
  });
}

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
  const path = "**/api/v1/scratchpad?*";
  await page.route(path, (r) =>
    r.fulfill({ status: 400, json: { detail: "Could not load notes." } }),
  );
  await page.goto("/ideate#scratch-" + note.id);
  const retry = page.getByRole("button", { name: "Try again", exact: true });
  await expect(retry).toBeVisible({ timeout: 15000 });
  await page.unroute(path);
  await retry.click();
  await expect(page.getByRole("region", { name: "Write post", exact: true })).toContainText(
    "Saved example",
  );
});

test("switching to Week during capture offers to resume the draft", async ({ page, request }) => {
  const auth = await registerUser(request, `board-${randomUUID()}@example.com`);
  await createWorkspace(request, auth.token, "Studio");
  await authenticatePage(page, auth.token);
  await page.goto("/ideate");
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/v1/scratchpad", async (route) => {
    await wait;
    await route.continue();
  });
  const pending = page.waitForRequest(
    (r) => r.url().endsWith("/scratchpad") && r.method() === "POST",
  );
  await page.getByRole("textbox", { name: "Add to Scratchpad" }).fill("Slow note");
  await page.locator("form").getByRole("button", { name: "Write post", exact: true }).click();
  await pending;
  const week = page.getByRole("button", { name: "Week", exact: true });
  try {
    await week.click();
  } finally {
    release();
  }
  const resume = page.getByRole("button", { name: "Resume draft", exact: true });
  await expect(resume).toBeVisible();
  await expect(week).toHaveAttribute("aria-pressed", "true");
  await resume.click();
  await expect(page.getByRole("textbox", { name: "Draft text", exact: true })).toHaveValue(
    "Slow note",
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
      await page.goto("/ideate");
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
        await button("Delete note").click();
        await field("Working note").fill("Recent edits");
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
  const input = page.getByRole("textbox", { name: "Add to Scratchpad" });
  await page.route(
    "**/api/v1/scratchpad",
    (route) => route.fulfill({ status: 503, json: { detail: "Try later." } }),
    { times: 1 },
  );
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
  await page.keyboard.press("ControlOrMeta+k");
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
