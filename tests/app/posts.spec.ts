import { execute } from "./database";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import {
  authenticatePage,
  createPublication,
  createWorkspace,
  registerUser,
  expectPostText,
} from "./helpers";

test("the history close button stays above the first event on phones", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const { token } = await registerUser(request, `history-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, token, "History");
  const post = await createPublication(request, token, workspace.id, "Studio tour");
  await authenticatePage(page, token);
  await page.goto("/publications/" + post.id);
  await page.getByRole("button", { name: "Post settings", exact: true }).first().click();
  await page.getByText("Version history", { exact: true }).click();
  const drawer = page.getByTestId("publication-history-drawer");
  const close = drawer.getByRole("button", { name: "Close", exact: true });
  await expect(drawer.getByText("Post created")).toBeVisible();
  const start = await page
    .getByTestId("publication-history-scroll")
    .evaluate((el) => el.getBoundingClientRect().top);
  expect(await close.evaluate((el) => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(
    start,
  );
  await close.click();
  await expect(drawer).toBeHidden();
});

test.describe("calendar date selection", () => {
  test("Calendar keeps the chosen date across Month and Week and opens the composer on that date", async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.clock.setFixedTime(new Date("2026-09-30T12:00:00Z"));
    await page.emulateMedia({ reducedMotion: "reduce" });
    const auth = await registerUser(request, `agenda-labels-${randomUUID()}@example.com`);
    const workspace = await createWorkspace(request, auth.token, "Agenda labels");
    expect(
      (
        await request.patch(`/api/v1/workspaces/${workspace.id}/settings`, {
          headers: { Authorization: `Bearer ${auth.token}` },
          data: { timezone: "UTC", week_start: 0 },
        })
      ).ok(),
    ).toBe(true);
    const publication = await createPublication(
      request,
      auth.token,
      workspace.id,
      "Audit cross-month week",
    );
    execute(
      `UPDATE publications SET status='published',actual_run_at='2026-09-28 12:00:00+00:00' WHERE id='${publication.id}';`,
    );
    await authenticatePage(page, auth.token);
    await page.goto("/calendar");
    await page.setViewportSize({ width: 1168, height: 850 });
    await expect(
      page.locator('[data-calendar-day="2026-09-28"] [data-calendar-item]'),
    ).toBeVisible();
    await page.getByRole("button", { name: "Week", exact: true }).click();
    await expect(page.locator("[data-calendar-week-item]:visible")).toHaveCount(1);
    await page.getByRole("button", { name: "Month", exact: true }).click();
    await page.setViewportSize({ width: 390, height: 850 });
    const picker = page.getByTestId("calendar-date-picker");
    const chosenDate = picker.getByRole("button", { name: "Monday, Sep 28", exact: true });
    await chosenDate.click();
    await expect(chosenDate).toHaveAccessibleDescription("1 post");
    await page.getByRole("button", { name: "Week", exact: true }).click();
    await expect(page.locator("main p[aria-live='polite']")).toHaveText(/Sep 27.*Oct 3/);
    await expect(chosenDate).toHaveAttribute("aria-pressed", "true");
    await chosenDate.focus();
    await page.keyboard.press("ArrowUp");
    const previousWeekDate = picker.getByRole("button", {
      name: "Monday, Sep 21",
      exact: true,
    });
    await expect(previousWeekDate).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(chosenDate).toBeFocused();
    await expect(page.getByRole("button", { name: /Audit cross-month week/ })).toBeVisible();
    const selectionColor = await chosenDate.evaluate(
      (element) => getComputedStyle(element).backgroundColor,
    );
    const nextMonthDate = picker.getByRole("button", { name: "Thursday, Oct 1", exact: true });
    await nextMonthDate.click();
    await expect(nextMonthDate).toHaveAttribute("aria-pressed", "true");
    await expect(chosenDate).toHaveAttribute("aria-pressed", "false");
    await expect
      .poll(() => nextMonthDate.evaluate((element) => getComputedStyle(element).backgroundColor))
      .toBe(selectionColor);
    await expect(page.getByRole("heading", { name: "Thursday, Oct 1", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: /Audit cross-month week/ })).toHaveCount(0);
    await page.getByRole("button", { name: "Month", exact: true }).click();
    await expect(
      picker.getByRole("button", { name: "Thursday, Oct 1", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("button", { name: "Create post", exact: true }).click();
    await expect(page).toHaveURL(/date=2026-10-01/);
    expect(errors).toEqual([]);
  });

  test.describe("touch tablet", () => {
    test.use({ hasTouch: true });
    test("Calendar keeps simultaneous posts reachable in Month and Week", async ({
      page,
      request,
    }) => {
      await page.clock.setFixedTime(new Date("2026-09-30T12:00:00Z"));
      await page.setViewportSize({ width: 1024, height: 768 });
      const auth = await registerUser(request, `busy-week-${randomUUID()}@example.com`);
      const workspace = await createWorkspace(request, auth.token, "Product updates");
      const headers = { Authorization: `Bearer ${auth.token}` };
      expect(
        (
          await request.patch(`/api/v1/workspaces/${workspace.id}/settings`, {
            headers,
            data: { timezone: "UTC" },
          })
        ).ok(),
      ).toBe(true);
      const titles = ["A new editor", "Seven improvements", "From the team", "September recap"];
      for (const title of titles) {
        const post = await createPublication(request, auth.token, workspace.id, title);
        execute(
          `UPDATE publications SET status='published',actual_run_at='2026-09-30 11:58:00+00:00' WHERE id='${post.id}';`,
        );
      }
      await authenticatePage(page, auth.token);
      await page.goto("/calendar");
      const dayView = page.getByTestId("calendar-day-view");
      for (const [view, more] of [
        ["Month", "+3 more"],
        ["Week", "+3 more"],
      ]) {
        await page.getByRole("button", { name: view, exact: true }).click();
        const overflow = page.getByText(more, { exact: true });
        const cards = page.locator(
          "[data-calendar-item]:visible, [data-calendar-week-item]:visible",
        );
        await expect(cards.first()).toBeVisible();
        await expect(overflow).toBeVisible();
        const card = await cards.last().boundingBox();
        const moreButton = await overflow.boundingBox();
        expect(
          card!.y + card!.height <= moreButton!.y || card!.x + card!.width <= moreButton!.x,
        ).toBe(true);
        if (view === "Month") {
          const day = page.locator('[data-calendar-day="2026-09-30"]');
          const date = await day.getByRole("button").first().boundingBox();
          const first = await day.locator("[data-calendar-item]").first().boundingBox();
          expect(date!.y + date!.height).toBeLessThanOrEqual(first!.y);
        }
        await overflow.click();
        for (const title of titles)
          await expect(dayView.getByText(title, { exact: true })).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(dayView).toBeHidden();
      }
      await page.getByRole("button", { name: "Month", exact: true }).click();
      const day = page.locator('[data-calendar-day="2026-10-01"]');
      await day.getByRole("button", { name: /Create post/ }).click();
      await expect(page).toHaveURL(/date=2026-10-01/);
    });
  });

  test("Calendar marks a scheduled post that needs approval after review becomes required", async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);
    const english = JSON.parse(
      readFileSync(new URL("../../apps/web/messages/en.json", import.meta.url), "utf8"),
    ) as Record<string, string>;
    const needsApproval = english.workflows_awaiting_approval;
    await page.clock.setFixedTime(new Date("2026-09-30T12:00:00Z"));
    const auth = await registerUser(request, `calendar-review-${randomUUID()}@example.com`);
    const workspace = await createWorkspace(request, auth.token, "Calendar review");
    const settings = (data: Record<string, unknown>) =>
      request.patch(`/api/v1/workspaces/${workspace.id}/settings`, {
        headers: { Authorization: `Bearer ${auth.token}` },
        data,
      });
    expect((await settings({ timezone: "UTC", week_start: 0 })).ok()).toBe(true);
    const publication = await createPublication(
      request,
      auth.token,
      workspace.id,
      "Scheduled before review was required",
    );
    // Read fixture: no jobs or destinations, so nothing can be delivered.
    execute(
      `UPDATE publications SET status='scheduled', scheduled_at='2026-10-02 15:00:00+00:00' WHERE id='${publication.id}';`,
    );
    const ordinary = await createPublication(
      request,
      auth.token,
      workspace.id,
      "Published already",
    );
    execute(
      `UPDATE publications SET status='published', actual_run_at='2026-10-02 09:00:00+00:00' WHERE id='${ordinary.id}';`,
    );
    const enable = await settings({ require_client_review: true });
    expect(enable.ok(), await enable.text()).toBe(true);

    await authenticatePage(page, auth.token);
    await page.setViewportSize({ width: 1220, height: 755 });
    await page.addInitScript(() => localStorage.setItem("mode-watcher-mode", "dark"));
    await page.goto("/calendar");
    const chip = page
      .locator("[data-calendar-item]")
      .filter({ hasText: "Scheduled before review" });
    await expect(chip).toBeVisible();
    await expect(chip).toHaveAccessibleName(
      `Scheduled before review was required · ${needsApproval}`,
    );
    await expect(
      page.locator("[data-calendar-item]").filter({ hasText: "Published already" }),
    ).toHaveAccessibleName("Published already");

    await page.setViewportSize({ width: 390, height: 844 });
    await page
      .getByTestId("calendar-date-picker")
      .getByRole("button", { name: /Oct 2$/ })
      .click();
    const row = page.getByRole("button").filter({ hasText: "Scheduled before review" });
    await expect(row).toContainText(needsApproval);
    await expect(
      page.getByRole("button").filter({ hasText: "Published already" }),
    ).not.toContainText(needsApproval);
  });
});

test.describe("post list and details", () => {
  test("publications keeps the main workflow clear across list, search, and calendar", async ({
    page,
    request,
  }) => {
    const auth = await registerUser(request, `publications-ux-${randomUUID()}@example.com`);
    const workspace = await createWorkspace(request, auth.token, "Publication workspace");
    const created = await createPublication(
      request,
      auth.token,
      workspace.id,
      "A clear launch note for the publication workspace",
    );
    await authenticatePage(page, auth.token);

    await page.goto("/publications?tab=drafts");
    await expect(page.getByRole("heading", { name: "Posts", exact: true })).toBeVisible();
    await expect(page.getByRole("searchbox", { name: "Search posts" })).toBeVisible();
    const selectedTab = page.getByRole("tab", { name: "Drafts", exact: true });
    await expect(selectedTab).toHaveCSS("border-radius", "0px");
    await expect(selectedTab).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(page.getByTestId("publication-list")).toContainText("A clear launch note");

    await page.getByRole("searchbox", { name: "Search posts" }).fill("does not exist");
    await expect(page.getByTestId("publication-list")).toHaveCount(0);
    await page.getByRole("searchbox", { name: "Search posts" }).fill("launch note");
    await expect(page.getByTestId("publication-list")).toContainText("A clear launch note");

    await page
      .getByRole("link", { name: "A clear launch note for the publication workspace" })
      .click();
    await expect(page).toHaveURL(new RegExp(`/publications/${created.id}$`));

    await page.goto("/publications?tab=drafts");
    await page.getByRole("link", { name: "Calendar" }).click();
    await expect(page).toHaveURL(/\/calendar$/);
    await expect(page.getByRole("heading", { name: "Posts", exact: true })).toBeVisible();
    await page.getByRole("link", { name: "List" }).click();
    await expect(page).toHaveURL(/\/publications(?:\?.*)?$/);
    await expect(page.getByRole("tab", { name: "Drafts" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await page.getByRole("tab", { name: "Published", exact: true }).click();
    // The tab is written to the URL asynchronously and the URL wins on reload.
    await expect(page).toHaveURL(/[?&]tab=published(?:&|$)/);
    await page.reload();
    await expect(page.getByRole("tab", { name: "Published", exact: true })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole("tab", { name: "Drafts", exact: true }).click();
    await expect(page.getByRole("tab", { name: "Drafts", exact: true })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  test("publication delivery details keep distinct targets for the same account", async ({
    page,
    request,
  }) => {
    const auth = await registerUser(request, `publication-targets-${randomUUID()}@example.com`);
    const workspace = await createWorkspace(request, auth.token, "Multiple targets");
    const publication = await createPublication(
      request,
      auth.token,
      workspace.id,
      "One account, two destinations",
    );
    await authenticatePage(page, auth.token);
    await page.route("**/api/v1/publications?**", async (route) => {
      const response = await route.fetch();
      const publications = await response.json();
      await route.fulfill({
        response,
        json: publications.map((item: { id: string }) =>
          item.id === publication.id
            ? {
                ...item,
                renditions: ["first-channel", "second-channel"].map((target, index) => ({
                  id: `rendition-${index}`,
                  social_account_id: "same-account",
                  platform: "telegram",
                  target_key: target,
                  status: "draft",
                  segments: [],
                  metadata: {},
                })),
              }
            : item,
        ),
      });
    });
    await page.goto("/publications?tab=drafts");
    const list = page.getByTestId("publication-list");
    await expect(list).toContainText("One account, two destinations");
    await expect(list.getByText("Telegram, 2 destinations").first()).toBeAttached();
    execute(
      `UPDATE publications SET status='scheduled',scheduled_at='2099-01-01 12:00:00+00:00' WHERE id='${publication.id}';`,
    );
    await page.goto("/publications?tab=scheduled&view=grid");
    const grid = page.getByTestId("publication-grid");
    await expect(grid).toContainText("One account, two destinations");
    await expect(grid.getByText("Telegram, 2 destinations")).toBeAttached();
  });

  test("the copied delivery report identifies a failed carousel item without sharing its URL", async ({
    page,
    request,
  }) => {
    const auth = await registerUser(request, `media-report-${randomUUID()}@example.com`);
    const workspace = await createWorkspace(request, auth.token, "Media report");
    const post = await createPublication(request, auth.token, workspace.id, "Carousel");
    await authenticatePage(page, auth.token);
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.route("**/api/v1/publications?**", (route) =>
      route.fulfill({
        json: [
          {
            ...post,
            status: "failed",
            renditions: [
              {
                id: "carousel",
                social_account_id: "threads",
                platform: "threads",
                status: "failed",
                error_message: "Threads could not download carousel item 7.",
                delivery: {
                  state: "rejected",
                  error_code: "meta:media_download_failed:1:2207052:subcode:2207052",
                  media_failure: { operation: "create_container", item: 7, trace_id: "fb-7" },
                  external_url: "https://example.com/private.jpg?key=secret",
                },
              },
            ],
          },
        ],
      }),
    );
    await page.goto("/publications?tab=failed");
    const failedRow = page.getByRole("main").getByRole("listitem").filter({ hasText: "Carousel" });
    await expect(failedRow).toContainText("Threads could not download carousel item 7.");
    await failedRow.getByRole("button", { name: /^Actions for/ }).click();
    await page.getByRole("menuitem", { name: "Copy diagnostic report" }).click();
    let report = "";
    await expect
      .poll(async () => {
        report = await page.evaluate(() => navigator.clipboard.readText());
        return report;
      })
      .toContain("2207052");
    expect(report).toContain("media_item=7");
    expect(report).toContain("create_container");
    expect(report).toContain("fb-7");
    expect(report).not.toContain("private.jpg");

    execute(`
      UPDATE publications SET status='published', actual_run_at=CURRENT_TIMESTAMP WHERE id='${post.id}';
      INSERT INTO publication_lifecycle_events(id, workspace_id, publication_id, type, status, metadata_json)
      VALUES ('${randomUUID()}', '${workspace.id}', '${post.id}', 'failed', 'failed',
        '{"error_code":"meta:media_download_failed:1:2207052","media_failure":{"operation":"create_container","item":7,"trace_id":"fb-7"}}');
    `);
    await page.goto(`/publications/${post.id}`);
    await page.getByRole("button", { name: "Post actions", exact: true }).click();
    await page.getByRole("menuitem", { name: "Version history", exact: true }).click();
    const failure = page
      .getByRole("dialog")
      .getByRole("listitem")
      .filter({ hasText: "Could not publish" });
    await expect(failure.getByText(/2207052/)).toBeHidden();
    await failure.getByText("Delivery details", { exact: true }).click();
    await expect(failure.getByText(/2207052.*media_item=7.*fb-7/s)).toBeVisible();
  });

  test("published records show a confirmed local removal action", async ({ page, request }) => {
    const auth = await registerUser(request, `published-delete-${randomUUID()}@example.com`);
    const workspace = await createWorkspace(request, auth.token, "Published cleanup");
    const created = await createPublication(
      request,
      auth.token,
      workspace.id,
      "A removed test post",
    );
    execute(
      `UPDATE publications SET status='published', actual_run_at=CURRENT_TIMESTAMP WHERE id='${created.id}';`,
    );
    const stored = await request.get(`/api/v1/publications/${created.id}`, {
      headers: { Authorization: `Bearer ${auth.token}` },
    });
    expect((await stored.json()).status).toBe("published");
    await authenticatePage(page, auth.token);
    await page.goto(`/publications/${created.id}`);
    await page.getByRole("button", { name: "Post actions", exact: true }).click();
    await page.getByRole("menuitem", { name: "Remove from OpenPost", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("Posts on social networks will not be deleted");
    await dialog.getByRole("button", { name: "Remove from OpenPost", exact: true }).click();
    await expect(page).toHaveURL(/\/publications(?:\?.*)?$/);
    const result = await request.get(`/api/v1/publications/${created.id}`, {
      headers: { Authorization: `Bearer ${auth.token}` },
    });
    expect(result.status()).toBe(404);
  });
});

test.describe("schedule clock", () => {
  const clocks = [
    {
      workspaceZone: "Europe/Lisbon",
      browserZone: "Asia/Tokyo",
      scheduledTime: "4:00 PM",
      publishedTime: "4:11 PM",
      dstTime: "1:57 AM",
      boundarySchedule: "2026-10-02T23:02:00Z",
      boundaryDispatch: "2026-10-02T22:57:00Z",
      dayFrom: "2026-10-02T23:00:00Z",
      dayBefore: "2026-10-03T23:00:00Z",
    },
    {
      workspaceZone: "UTC",
      browserZone: "America/Los_Angeles",
      scheduledTime: "3:00 PM",
      publishedTime: "3:11 PM",
      dstTime: "12:57 AM",
      boundarySchedule: "2026-10-03T00:02:00Z",
      boundaryDispatch: "2026-10-02T23:57:00Z",
      dayFrom: "2026-10-03T00:00:00Z",
      dayBefore: "2026-10-04T00:00:00Z",
    },
  ] as const;

  for (const clock of clocks) {
    test.describe(`${clock.workspaceZone} workspace and ${clock.browserZone} browser`, () => {
      test.use({ timezoneId: clock.browserZone });
      test("planned List and Calendar share the authored clock while published outcomes use actual time", async ({
        page,
        request,
      }) => {
        test.setTimeout(90_000);
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        page.on("console", (message) => {
          if (message.type() === "error") errors.push(message.text());
        });
        const auth = await registerUser(request, `schedule-clock-${randomUUID()}@example.com`);
        const workspace = await createWorkspace(request, auth.token, "Schedule clock");
        const headers = { Authorization: `Bearer ${auth.token}` };
        const settings = await request.patch(`/api/v1/workspaces/${workspace.id}/settings`, {
          headers,
          data: { timezone: clock.workspaceZone },
        });
        expect(settings.ok()).toBe(true);
        const fixtures = [
          {
            text: "Audit schedule with dispatch jitter",
            status: "scheduled",
            scheduledAt: "2026-10-02T15:00:00Z",
            actualAt: "2026-10-02T15:11:00Z",
            day: "Oct 2",
            time: clock.scheduledTime,
          },
          {
            text: "Audit authored midnight boundary",
            status: "scheduled",
            scheduledAt: clock.boundarySchedule,
            actualAt: clock.boundaryDispatch,
            day: "Oct 3",
            time: "12:02 AM",
          },
          {
            text: "Audit publishing through autumn clock change",
            status: "publishing",
            scheduledAt: "2026-10-25T00:57:00Z",
            actualAt: "2026-10-25T01:02:00Z",
            day: "Oct 25",
            time: clock.dstTime,
          },
          {
            text: "Audit published recorded outcome",
            status: "published",
            scheduledAt: "2026-10-02T15:00:00Z",
            actualAt: "2026-10-02T15:11:00Z",
            day: "Oct 2",
            time: clock.publishedTime,
          },
        ];
        const records: Array<{ id: string; scheduledAt: string; actualAt: string }> = [];
        for (const fixture of fixtures) {
          const publication = await createPublication(
            request,
            auth.token,
            workspace.id,
            fixture.text,
          );
          // Read fixtures have no jobs or provider destinations, so no delivery can execute.
          execute(
            `UPDATE publications SET status='${fixture.status}', scheduled_at='${fixture.scheduledAt.replace("T", " ").replace("Z", "+00:00")}', actual_run_at='${fixture.actualAt.replace("T", " ").replace("Z", "+00:00")}', random_delay_minutes=15 WHERE id='${publication.id}';`,
          );
          records.push({
            id: publication.id,
            scheduledAt: fixture.scheduledAt,
            actualAt: fixture.actualAt,
          });
        }
        const boundaryRange = await request.get("/api/v1/publications", {
          headers,
          params: {
            workspace_id: workspace.id,
            calendar_from: clock.dayFrom,
            calendar_before: clock.dayBefore,
          },
        });
        expect(boundaryRange.ok()).toBe(true);
        expect((await boundaryRange.json()).map((item: { id: string }) => item.id)).toEqual([
          records[1].id,
        ]);
        await page.clock.setFixedTime(new Date("2026-10-02T12:00:00Z"));
        await page.setViewportSize({ width: 390, height: 900 });
        await authenticatePage(page, auth.token);
        await page.goto("/calendar");
        for (const fixture of fixtures) {
          await page
            .getByTestId("calendar-date-picker")
            .getByRole("button", { name: new RegExp(`${fixture.day}$`) })
            .click();
          const item = page.getByRole("button").filter({ hasText: fixture.text });
          await expect(item).toContainText(fixture.time);
          await expect(
            item.locator("xpath=ancestor::section[1]").getByRole("heading"),
          ).toContainText(fixture.day);
        }
        await page.getByRole("link", { name: "List", exact: true }).click();
        await page.getByRole("tab", { name: "Scheduled", exact: true }).click();
        const listed = (fixture: (typeof fixtures)[number]) =>
          page.getByRole("main").getByRole("listitem").filter({ hasText: fixture.text });
        const listedDay = (fixture: (typeof fixtures)[number]) =>
          listed(fixture).locator("xpath=ancestor::section[1]").getByRole("heading");
        for (const fixture of fixtures.filter((item) => item.status === "scheduled")) {
          await expect(listed(fixture)).toContainText(fixture.time);
          await expect(listedDay(fixture)).toContainText(fixture.day);
        }
        // A post being sent has its own place, so its date reads on the row.
        await expect(page.getByTestId("posts-going-out")).toContainText(
          `${fixtures[2].day}, ${fixtures[2].time}`,
        );
        await page.emulateMedia({ reducedMotion: "reduce" });
        await page.setViewportSize({ width: 1280, height: 900 });
        await page.reload();
        await expect(page.getByRole("tab", { name: "Scheduled", exact: true })).toHaveAttribute(
          "aria-selected",
          "true",
        );
        const scheduled = listed(fixtures[0]);
        await expect(scheduled).toContainText(clock.scheduledTime);
        await expect(listedDay(fixtures[0])).toContainText("Oct 2");
        const calendar = page.getByRole("link", { name: "Calendar", exact: true });
        await calendar.focus();
        await page.keyboard.press("Enter");
        await expect(page.getByRole("heading", { name: "Posts", exact: true })).toBeVisible();
        await expect(page.getByRole("button").filter({ hasText: fixtures[0].text })).toContainText(
          clock.scheduledTime,
        );
        const list = page.getByRole("link", { name: "List", exact: true });
        await list.focus();
        await page.keyboard.press("Enter");
        await expect(page.getByRole("tab", { name: "Scheduled", exact: true })).toHaveAttribute(
          "aria-selected",
          "true",
        );
        await expect(scheduled).toContainText(clock.scheduledTime);
        await page.getByRole("tab", { name: "Published", exact: true }).click();
        await expect(listed(fixtures[3])).toContainText(fixtures[3].time);
        await expect(listedDay(fixtures[3])).toContainText(fixtures[3].day);
        for (const record of records) {
          const response = await request.get(`/api/v1/publications/${record.id}`, { headers });
          expect(response.ok()).toBe(true);
          const persisted = await response.json();
          expect(persisted.scheduled_at).toBe(record.scheduledAt);
          expect(persisted.actual_run_at).toBe(record.actualAt);
        }
        expect(errors).toEqual([]);
      });
    });
  }
});

test.describe("repost cycles", () => {
  test("edits a repost cycle", async ({ page, request }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const auth = await registerUser(request, `repost-cycle-${randomUUID()}@example.com`);
    const workspace = (await createWorkspace(request, auth.token, "Repost cycle")) as {
      id: string;
    };
    await authenticatePage(page, auth.token);
    const browserErrors: string[] = [];
    page.on("pageerror", (error) => browserErrors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") browserErrors.push(message.text());
    });

    let savedBody: unknown;
    await page.route(/\/api\/v1\/repost-automation(?:\?.*)?$/, async (route) => {
      if (route.request().method() === "PUT") {
        savedBody = route.request().postDataJSON();
      }
      const response = settingsResponse(workspace.id);
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(
          savedBody
            ? {
                ...response,
                policies: (savedBody as { policies: unknown[] }).policies,
              }
            : response,
        ),
      });
    });

    await page.goto("/workflows");
    await page.getByRole("link", { name: "Launch cycle", exact: true }).click();
    await expect(page).toHaveURL(/\/workflows\/reposts/);
    const settings = page.getByTestId("repost-automation-settings");
    await expect(settings).toBeVisible();
    await page.getByRole("tab", { name: "Runs", exact: true }).click();
    const reason = page.getByText("The post contains time-sensitive wording.");
    await expect(reason).toBeVisible();
    await expect(page.getByText("Skipped · 2/2")).toBeVisible();
    await page.getByText("Original launch rule", { exact: true }).click();
    await expect(page.getByText("Waiting · 1/2", { exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "Open post", exact: true })).toHaveAttribute(
      "href",
      "/publications/existing-publication",
    );
    await page.getByRole("tab", { name: "Configure", exact: true }).click();
    const sources = settings.getByRole("group", { name: "Source accounts" });
    const anySource = sources.getByRole("checkbox", { name: "Any compatible source account" });
    const specific = sources.getByRole("checkbox", { name: /launch-account/ });
    await anySource.click();
    await expect(specific).not.toBeChecked();
    await specific.click();
    await expect(specific).toBeChecked();
    await specific.click();
    await expect(anySource).not.toBeChecked();
    await expect(settings.getByRole("button", { name: "Save changes" })).toBeDisabled();
    await anySource.click();
    if (process.env.OPENPOST_CAPTURE_REPOSTS)
      await page.screenshot({ path: "tmp/ux-review/612-overview.png", animations: "disabled" });
    const freshness = settings.getByRole("switch", { name: "Skip time-sensitive posts" });
    await expect(freshness).not.toBeChecked();
    await freshness.focus();
    await freshness.press("Space");
    await expect(freshness).toBeChecked();
    for (const width of [1280, 390, 320]) {
      await page.setViewportSize({ width, height: 820 });
      await page.emulateMedia({
        colorScheme: width === 390 ? "dark" : "light",
        reducedMotion: "reduce",
      });
      await freshness.evaluate((el) => el.scrollIntoView({ block: "center" }));
      await settings.getByRole("button", { name: "Save changes" }).click({ trial: true });
      if (process.env.OPENPOST_CAPTURE_REPOSTS)
        await page.screenshot({ path: `tmp/ux-review/612-rule-${width}.png` });
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    const addRepost = settings.getByRole("button", { name: "Add repost" });
    await addRepost.focus();
    await expect(addRepost).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(settings.getByText("Repost 2")).toBeVisible();
    await expect(settings.getByText("Remove the previous repost first")).toBeVisible();
    await settings.getByRole("button", { name: "Save changes" }).click();
    await expect
      .poll(() => savedBody)
      .toEqual({
        workspace_id: workspace.id,
        expected_revision: "saved-revision",
        policies: [
          expect.objectContaining({
            rule: expect.objectContaining({
              check_freshness: true,
              stages: [
                { delay_seconds: 0, unrepost_previous: false },
                { delay_seconds: 900, unrepost_previous: true },
              ],
            }),
          }),
        ],
      });
    await settings.getByRole("group", { name: "Repost schedule" }).scrollIntoViewIfNeeded();
    expect(browserErrors).toEqual([]);
  });

  function settingsResponse(workspaceID: string) {
    return {
      workspace_id: workspaceID,
      can_manage: true,
      revision: "saved-revision",
      executions: [
        {
          id: "skipped-run",
          policy_name: "Launch reminder",
          publication_id: "skipped-publication",
          target_account_id: `${workspaceID}-account`,
          status: "skipped",
          current_stage: 2,
          total_stages: 2,
          created_at: "2026-09-21T12:00:00Z",
          error_code: "freshness_time_sensitive",
          error: "Provider independent fallback",
          rule: { check_freshness: true },
          history: [],
        },
        {
          id: "existing-run",
          policy_id: `${workspaceID}-policy`,
          policy_name: "Original launch rule",
          publication_id: "existing-publication",
          target_account_id: `${workspaceID}-account`,
          status: "pending",
          current_stage: 1,
          total_stages: 2,
          created_at: "2026-09-20T12:00:00Z",
          next_check_at: "2026-09-23T12:00:00Z",
          rule: {},
          history: [],
        },
      ],
      accounts: [
        {
          id: `${workspaceID}-account`,
          workspace_id: workspaceID,
          workspace_name: "Repost cycle",
          username: "launch-account",
          platform: "x",
          cross_workspace: false,
          grant_active: false,
          grant_required: false,
          supports_repost: true,
        },
      ],
      grants: [],
      policies: [
        {
          id: `${workspaceID}-policy`,
          name: "Launch cycle",
          enabled: true,
          source_account_ids: [],
          target_account_ids: [`${workspaceID}-account`],
          rule: {
            delay_seconds: 0,
            evaluation_window_seconds: 3600,
            threshold_mode: "all",
            min_likes: 0,
            min_comments: 0,
            min_reposts: 0,
            min_views: 0,
            require_plateau: false,
            plateau_checks: 2,
          },
        },
      ],
      supported_platforms: ["x"],
    };
  }
});

test.describe("thread reorder", () => {
  test("thread authoring reorder supports keyboard preview, drop, cancel, and undo", async ({
    page,
    request,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const unique = `authoring-order-${randomUUID()}@example.com`;
    const auth = await registerUser(request, unique);
    const workspace = await createWorkspace(request, auth.token, "Authoring order");
    const publication = await createPublication(
      request,
      auth.token,
      workspace.id,
      "First draft post",
    );
    await authenticatePage(page, auth.token);

    const saves: string[] = [];
    page.on("request", (request) => {
      if (request.method() !== "GET" && request.url().includes("/api/v1/publications")) {
        saves.push(`${request.method()} ${request.url()}`);
      }
    });

    await page.goto(`/publications/${publication.id}`);
    const composer = page.getByTestId("text-thread-composer-content");
    await expect(composer).toBeVisible({ timeout: 30000 });

    await page.locator("#post-textarea-0").fill("First edited post");
    await composer.getByRole("button", { name: "Add post", exact: true }).click();
    await expect(page.locator("#post-textarea-1")).toBeVisible();
    await page.locator("#post-textarea-1").fill("Second edited post");

    // Wait for the edits to autosave, then prove keyboard preview does not save again.
    await expect.poll(() => saves.length, { timeout: 10_000 }).toBeGreaterThan(0);
    saves.length = 0;
    const handles = composer.locator("[data-reorder-key]");
    await expect(handles).toHaveCount(2);
    await handles.nth(0).focus();
    await page.keyboard.press("Space");
    await page.keyboard.press("ArrowDown");
    await expectPostText(page.locator("#post-textarea-0"), "Second edited post");
    await expectPostText(page.locator("#post-textarea-1"), "First edited post");
    // Autosave debounces for about two seconds; no save may appear within that window.
    await expect(async () => expect(saves).not.toHaveLength(0)).not.toPass({ timeout: 2_500 });

    await page.keyboard.press("Escape");
    await expectPostText(page.locator("#post-textarea-0"), "First edited post");
    await expectPostText(page.locator("#post-textarea-1"), "Second edited post");

    await handles.nth(0).focus();
    await page.keyboard.press("Space");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Space");
    await expectPostText(page.locator("#post-textarea-0"), "Second edited post");
    await expectPostText(page.locator("#post-textarea-1"), "First edited post");

    const undo = composer.getByRole("button", { name: "Undo reorder", exact: true });
    await expect(undo).toBeVisible();
    await page.locator("#post-textarea-0").fill("Second edited after reorder");
    await undo.click();
    await expectPostText(page.locator("#post-textarea-0"), "First edited post");
    await expectPostText(page.locator("#post-textarea-1"), "Second edited after reorder");
    const text = page.locator("#post-textarea-1");
    const textBounds = await text.boundingBox();
    const removeBounds = await composer
      .getByRole("button", { name: "Remove post", exact: true })
      .nth(1)
      .boundingBox();
    const padding = await text.evaluate((element) =>
      parseFloat(getComputedStyle(element).paddingRight),
    );
    expect(textBounds).not.toBeNull();
    expect(removeBounds).not.toBeNull();
    expect(textBounds!.x + textBounds!.width - padding).toBeLessThanOrEqual(removeBounds!.x);
    expect(errors).toEqual([]);
  });
});
