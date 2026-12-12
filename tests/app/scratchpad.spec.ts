import { execute } from "./database";
import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { authenticatePage, createPublication, createWorkspace, registerUser } from "./helpers";

test.use({ serviceWorkers: "block" });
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
  await page.getByRole("button", { name: "Edit note" }).click();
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

  await page.getByRole("button", { name: "Adapt", exact: true }).click();
  await page.getByRole("button", { name: "The seventh glaze test worked." }).click();
  const brief = page.getByRole("textbox", { name: "What do you want to post about?" });
  await expect(brief).toHaveValue("The seventh glaze test worked.");
  await page.getByText("Voice and context", { exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Anything to keep in mind?" })).not.toHaveValue(
    /six months|chair/,
  );
  await page.keyboard.press("Escape");
  await note.getByRole("button", { name: "Plan", exact: true }).click();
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
  await page.getByRole("button", { name: "Gallery", exact: true }).click();
  await expect(page.getByRole("button", { name: "Gallery", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.getByText("Visible to workspace editors")).toBeVisible();
  await note.getByRole("button", { name: "Start draft" }).click();
  await expect(page.getByRole("textbox", { name: "Draft text", exact: true })).toBeVisible();
  await page
    .getByRole("textbox", { name: "Draft text", exact: true })
    .fill("Here are the first six attempts.");
  await page.getByRole("button", { name: "Save draft", exact: true }).click();
  await expect(page.getByRole("link", { name: "Open post", exact: true })).toBeVisible();
  const posts = await request.get(
    "/api/v1/publications?workspace_id=" + workspace.id + "&status=draft",
    { headers: { Authorization: "Bearer " + auth.token } },
  );
  expect(await posts.json()).toMatchObject([
    { source_text: "Here are the first six attempts.", status: "draft" },
  ]);
  await page.reload();
  await expect(
    page.locator("article").getByText("Here are the first six attempts.", { exact: true }),
  ).toHaveCount(1);
  await expect(page.getByRole("link", { name: "example.org" })).toBeVisible();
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
  await page.getByRole("button", { name: /No date/ }).click();
  await page.getByRole("button", { name: "Friday launch notes" }).click();
  await page.getByLabel("Choose date", { exact: true }).fill("2026-09-18");
  await page.getByRole("button", { name: "Plan", exact: true }).click();
  const cell = page.locator('[data-calendar-day="2026-09-18"]');
  const link = cell.getByRole("link", { name: "Tentative · Friday launch notes" });
  await expect(link).toBeVisible();
  await expect(page.getByRole("button", { name: "Plan", exact: true })).toBeHidden();
  await cell.getByRole("button").first().click();
  await expect(
    page.getByTestId("calendar-day-drawer").getByRole("link", { name: /Tentative/ }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await link.click();
  await expect(page.locator("#scratch-" + id)).toContainText("Friday launch notes");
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
  execute(
    `UPDATE publications SET status='scheduled', scheduled_at='2026-09-18 15:00:00+00:00' WHERE id='${post.id}'`,
  );
  for (const text of ["Launch notes", "Behind the scenes"]) {
    const source = await request.post("/api/v1/scratchpad", {
      headers,
      data: { workspace_id: workspace.id, text },
    });
    expect(source.ok()).toBe(true);
  }
  await authenticatePage(page, auth.token);
  await page.goto("/ideate");
  await page.getByRole("button", { name: "Save as inspiration" }).click();
  const input = page.getByRole("textbox", { name: "Add to Scratchpad" });
  await page.getByRole("textbox", { name: "Original author" }).fill("Mia Lane");
  await input.fill("My first chair took six months.");
  await input.press("Enter");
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
  expect((await notes()).every((n: { planned_date: string }) => !n.planned_date)).toBe(true);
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
  await page.getByRole("button", { name: "Choose from published posts" }).click();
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
