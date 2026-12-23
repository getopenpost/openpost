import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { execute } from "./database";
import { authenticatePage, createPublication, createWorkspace, registerUser } from "./helpers";

const NEEDS_IMAGE = "Instagram: Add an image.";

// Monday morning, so the whole week is ahead whenever this runs.
test("a week is planned, arranged, scheduled and taken back on the calendar", async ({
  page,
  request,
}) => {
  await page.clock.setFixedTime(new Date("2035-01-01T06:00:00Z"));
  await page.setViewportSize({ width: 1440, height: 960 });
  const auth = await registerUser(request, `plan-week-${randomUUID()}@example.com`);
  const headers = { Authorization: `Bearer ${auth.token}` };
  const workspace = await createWorkspace(request, auth.token, "Studio");
  const account = randomUUID();
  execute(
    `INSERT INTO social_accounts(id,workspace_id,slug,platform,account_id,account_username,access_token_encrypted,is_active) VALUES('${account}','${workspace.id}','studio','bluesky','did:plc:plan','studio.bsky.social','\\x00',true)`,
  );
  const write = (words: string) =>
    createPublication(request, auth.token, workspace.id, words, { social_account_ids: [account] });
  const glaze = await write("A new glaze");
  const market = await write("Winter market dates");
  const shelf = await write("The blue shelf");
  const read = async (id: string) =>
    (await request.get(`/api/v1/publications/${id}`, { headers })).json();

  // The account has no credentials, so what the network would say is written here.
  await page.route("**/api/v1/posting-schedules/free-times?**", (route) =>
    route.fulfill({
      json: {
        timezone: "UTC",
        times: [1, 2, 3, 4, 5].map((day) => ({
          at: `2035-01-0${day}T09:00:00Z`,
          date: `2035-01-0${day}`,
          time: "09:00",
        })),
      },
    }),
  );
  await page.route("**/api/v1/publications/batch-schedule/preview", (route) =>
    route.fulfill({
      json: {
        timezone: "UTC",
        items: route
          .request()
          .postDataJSON()
          .publication_ids.map((id: string) => ({
            publication_id: id,
            expected_revision: [glaze, market, shelf].find((post) => post.id === id)?.revision,
            title: "",
            preserved: false,
            ...(id === shelf.id ? { error: NEEDS_IMAGE } : {}),
          })),
      },
    }),
  );
  const confirmed: { publication_id: string; scheduled_at: string }[] = [];
  await page.route("**/api/v1/publications/batch-schedule/confirm", (route) => {
    const { items } = route.request().postDataJSON();
    confirmed.push(...items);
    for (const item of items)
      execute(
        `UPDATE publications SET status='scheduled',scheduled_at='${item.scheduled_at}',revision=revision+1 WHERE id='${item.publication_id}'`,
      );
    return route.fulfill({
      json: items.map((item: { publication_id: string }) => ({
        publication_id: item.publication_id,
        state: "scheduled",
      })),
    });
  });

  await authenticatePage(page, auth.token);
  await page.goto("/calendar");
  await page.getByRole("button", { name: "Plan my week", exact: true }).click();
  const bar = page.getByTestId("plan-bar");
  await expect(bar).toContainText("3 posts on 3 days");
  await expect(bar.getByRole("button", { name: "Schedule 2 posts", exact: true })).toBeVisible();

  const ghost = (words: string) =>
    page.locator('[data-calendar-key^="plan:"]').filter({ hasText: words });
  const day = (number: number) => page.locator(`[data-calendar-day="2035-01-0${number}"]`);

  // The keyboard moves one, and the way back works without a pointer.
  const before = await ghost("A new glaze").evaluate(
    (chip) => chip.closest<HTMLElement>("[data-calendar-day]")?.dataset.calendarDay,
  );
  await ghost("A new glaze").focus();
  await page.keyboard.press("Alt+ArrowRight");
  await page.keyboard.press("Enter");
  await expect(page.locator(`[data-calendar-day="${before}"]`)).not.toContainText("A new glaze");
  await expect(ghost("A new glaze")).toBeFocused();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(page.locator(`[data-calendar-day="${before}"]`)).toContainText("A new glaze");

  // A pointer drops one on another day, and on the bar to leave it out.
  await ghost("A new glaze").dragTo(day(4));
  await expect(day(4)).toContainText("A new glaze");
  await ghost("Winter market").dragTo(bar);
  await expect(bar).toContainText("2 posts on 2 days");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(bar).toContainText("3 posts on 3 days");
  expect((await read(glaze.id)).scheduled_at ?? "").toBe("");

  await bar.getByRole("button", { name: /Add an image/ }).click();
  await expect(page.getByRole("menuitem", { name: "The blue shelf" })).toHaveAttribute(
    "href",
    new RegExp(`/publications/${shelf.id}$`),
  );
  await page.keyboard.press("Escape");

  await bar.getByRole("button", { name: "Schedule 2 posts", exact: true }).click();
  await expect(bar).toContainText("2 posts scheduled");
  expect(confirmed.map((item) => item.publication_id).sort()).toEqual([glaze.id, market.id].sort());
  expect(confirmed.find((item) => item.publication_id === glaze.id)?.scheduled_at).toMatch(
    /^2035-01-04T09:00/,
  );
  // What cannot go out keeps its day as a draft.
  expect(await read(shelf.id)).toMatchObject({
    status: "draft",
    scheduled_at: expect.stringMatching(/^2035-01-0/),
  });

  await bar.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(bar).toContainText("3 posts on 3 days");
  for (const { id } of [glaze, market, shelf]) {
    const post = await read(id);
    expect(post.status).toBe("draft");
    expect(post.scheduled_at ?? "").toBe("");
  }
});

test("drafts chosen in the list are placed on the calendar", async ({ page, request }) => {
  const auth = await registerUser(request, `plan-chosen-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, auth.token, "Studio");
  for (const words of ["Studio tour", "Kiln opening"])
    await createPublication(request, auth.token, workspace.id, words);
  await authenticatePage(page, auth.token);
  await page.goto("/publications?tab=drafts&workspace_id=" + workspace.id);
  await page.getByRole("button", { name: "Select drafts", exact: true }).click();
  await page.getByRole("checkbox", { name: "Select post", exact: true }).first().check();
  await page.getByRole("link", { name: "Plan on calendar", exact: true }).click();
  await expect(page).toHaveURL(/\/calendar$/);
  await expect(page.getByTestId("plan-bar")).toBeVisible();
  const ghosts = page.locator('[data-calendar-key^="plan:"]');
  await expect(ghosts).toHaveCount(1);

  // Create leads here for the whole week, and the plan starts once.
  await page.getByTestId("plan-bar").getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(ghosts).toHaveCount(0);
  await page.goto("/ideate");
  await page.getByRole("link", { name: "Plan my week", exact: true }).click();
  await expect(page).toHaveURL(/\/calendar$/);
  await expect(ghosts).toHaveCount(2);
  await page.getByTestId("plan-bar").getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(ghosts).toHaveCount(0);
});
