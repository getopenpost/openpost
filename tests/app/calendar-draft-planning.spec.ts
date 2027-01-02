import { execute } from "./database";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test, type APIRequestContext } from "@playwright/test";
import {
  authenticatePage,
  createPublication,
  createWorkspace,
  registerUser,
  reloadAfterClosing,
} from "./helpers";

async function readPublication(request: APIRequestContext, token: string, id: string) {
  const response = await request.get(`/api/v1/publications/${id}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(response.ok()).toBe(true);
  return (await response.json()) as { status: string; scheduled_at?: string };
}

test.describe("calendar draft planning", () => {
  test("sidebar drafts get tentative dates on the Calendar and stay drafts", async ({
    page,
    request,
  }) => {
    await page.clock.setFixedTime(new Date("2054-09-30T12:00:00Z"));
    await page.emulateMedia({ reducedMotion: "reduce" });
    const auth = await registerUser(request, `calendar-drafts-${randomUUID()}@example.com`);
    const workspace = await createWorkspace(request, auth.token, "Draft planning");
    expect(
      (
        await request.patch(`/api/v1/workspaces/${workspace.id}/settings`, {
          headers: { Authorization: `Bearer ${auth.token}` },
          data: { timezone: "UTC", week_start: 0 },
        })
      ).ok(),
    ).toBe(true);
    const dated = await createPublication(request, auth.token, workspace.id, "Dated plan");
    const undated = await createPublication(request, auth.token, workspace.id, "Launch notes");
    execute(
      `UPDATE publications SET scheduled_at='2054-10-05 10:00:00+00:00' WHERE id='${dated.id}';`,
    );

    await authenticatePage(page, auth.token);
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.goto("/calendar");

    // An authored date on a draft shows as tentative, not as a scheduled post.
    const datedChip = page.locator('[data-calendar-day="2054-10-05"] [data-calendar-tentative]');
    await expect(datedChip).toContainText("Dated plan");
    await expect(datedChip).toHaveAccessibleDescription(/Draft, not scheduled/);

    // Drag a sidebar draft onto a month day.
    const sidebarDraft = page.getByRole("link", {
      name: "Resume draft: Launch notes",
    });
    await sidebarDraft.dragTo(page.locator('[data-calendar-day="2054-10-07"]'));
    await expect(
      page.locator('[data-calendar-day="2054-10-07"] [data-calendar-tentative]'),
    ).toContainText("Launch notes");
    let planned = await readPublication(request, auth.token, undated.id);
    expect(planned.status).toBe("draft");
    expect(new Date(planned.scheduled_at ?? "").toISOString()).toBe("2054-10-07T09:00:00.000Z");

    await expect(sidebarDraft.locator("time")).toHaveAttribute("datetime", /^2054-10-07T09:00/);
    if (process.env.OPENPOST_CAPTURE_LINKS)
      await page.screenshot({
        path: "tmp/links-ux-mockups/calendar-new.png",
        animations: "disabled",
      });
    // Move the planned chip, then use the sidebar again with its new revision.
    await page
      .locator('[data-calendar-day="2054-10-07"] [data-calendar-tentative]')
      .dragTo(page.locator('[data-calendar-day="2054-10-08"]'));
    await expect
      .poll(async () => (await readPublication(request, auth.token, undated.id)).scheduled_at)
      .toMatch(/^2054-10-08T09:00/);

    await expect(sidebarDraft.locator("time")).toHaveAttribute("datetime", /^2054-10-08T09:00/);

    // Drop on a week slot to change the day and the hour.
    await page.getByRole("button", { name: "Week", exact: true }).click();
    const slot = page.getByRole("button", { name: /^Create post 2054-10-01 / }).nth(14);
    await slot.scrollIntoViewIfNeeded();
    await sidebarDraft.dragTo(slot);
    await expect
      .poll(async () => {
        planned = await readPublication(request, auth.token, undated.id);
        return new Date(planned.scheduled_at ?? "").toISOString();
      })
      .toBe("2054-10-01T14:30:00.000Z");
    expect(planned.status).toBe("draft");
    await expect(page.locator("[data-calendar-week-item][data-calendar-tentative]")).toContainText(
      "Launch notes",
    );

    // Keyboard fallback: plan from the draft's actions menu.
    await page.getByRole("button", { name: "Actions for draft: Dated plan" }).click();
    await page.getByRole("menuitem", { name: "Plan on calendar" }).click();
    const dialog = page.getByRole("dialog", { name: "Plan draft" });
    await dialog.getByLabel("Schedule time", { exact: true }).fill("2054-10-09T11:15");
    await dialog.getByRole("button", { name: "Save planned date" }).click();
    await expect(dialog).toBeHidden();
    // The message leads with the new date, and Undo gives back the earlier one.
    const message = page.locator("[data-sonner-toast]", { hasText: "Planned for Oct 9." });
    await expect(message).toContainText("“Dated plan”");
    const keyboardPlanned = await readPublication(request, auth.token, dated.id);
    expect(keyboardPlanned.status).toBe("draft");
    expect(new Date(keyboardPlanned.scheduled_at ?? "").toISOString()).toBe(
      "2054-10-09T11:15:00.000Z",
    );
    await message.getByRole("button", { name: "Undo" }).click();
    await expect
      .poll(async () => (await readPublication(request, auth.token, dated.id)).scheduled_at)
      .toMatch(/^2054-10-05T10:00/);
  });

  test("Calendar plans linked drafts with a time without duplicating an idea", async ({
    page,
    request,
  }) => {
    await page.clock.setFixedTime(new Date("2054-09-10T12:00:00Z"));
    const auth = await registerUser(request, `calendar-phone-${randomUUID()}@example.com`);
    const workspace = await createWorkspace(request, auth.token, "Draft planning");
    const headers = { Authorization: `Bearer ${auth.token}` };
    const draft = await createPublication(request, auth.token, workspace.id, "Launch party");
    expect(
      (
        await request.post("/api/v1/scratchpad/drafts/" + draft.id, {
          headers,
          data: { workspace_id: workspace.id, planned_date: "2054-09-10" },
        })
      ).ok(),
    ).toBe(true);
    await authenticatePage(page, auth.token);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/calendar");
    const choose = page.getByRole("button", { name: /Plan a date/ });
    await choose.click();
    await page.getByRole("button", { name: /^Launch party/ }).click();
    const dialog = page.getByRole("dialog", { name: "Plan draft" });
    await expect(dialog.getByTestId("schedule-readback")).toContainText("September 10");
    await dialog.getByLabel("Publish time").fill("14:30");
    await dialog.getByRole("button", { name: "Save planned date" }).click();
    await expect(dialog).toBeHidden();
    const agenda = page.locator('[data-calendar-agenda-day="2054-09-10"]');
    await expect(
      agenda.getByRole("button", { name: /Launch party Draft, not scheduled/ }),
    ).toHaveCount(1);
    if (process.env.OPENPOST_CAPTURE_LINKS)
      await page.screenshot({ path: "tmp/ux-review/calendar-phone.png", animations: "disabled" });
    await expect(page.getByRole("link", { name: /Tentative · Launch party/ })).toHaveCount(0);
    const saved = await readPublication(request, auth.token, draft.id);
    expect(saved.status).toBe("draft");
    expect(saved.scheduled_at).toMatch(/^2054-09-10T14:30/);
    await reloadAfterClosing(page);
    await choose.click();
    await page.getByRole("button", { name: /^Launch party.*Sep 10$/ }).click();
    await expect(dialog.getByLabel("Publish time")).toHaveValue("14:30");
    await expect(dialog.getByText("Launch party", { exact: true })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Clear date" })).toBeVisible();
  });

  test("Posts drafts plan a timed date on a phone and stay drafts", async ({ page, request }) => {
    await page.clock.setFixedTime(new Date("2054-09-30T12:00:00Z"));
    await page.emulateMedia({ reducedMotion: "reduce" });
    const auth = await registerUser(request, `posts-draft-plan-${randomUUID()}@example.com`);
    const workspace = await createWorkspace(request, auth.token, "Phone draft planning");
    expect(
      (
        await request.patch(`/api/v1/workspaces/${workspace.id}/settings`, {
          headers: { Authorization: `Bearer ${auth.token}` },
          data: { timezone: "America/New_York", week_start: 0 },
        })
      ).ok(),
    ).toBe(true);
    const draft = await createPublication(request, auth.token, workspace.id, "Phone plan");

    await authenticatePage(page, auth.token);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/publications?tab=drafts&workspace_id=${workspace.id}`);

    await page.getByRole("button", { name: /^Actions for Phone plan/ }).click();
    await page.getByRole("menuitem", { name: "Plan on calendar" }).click();
    const dialog = page.getByRole("dialog", { name: "Plan draft" });
    await dialog.getByLabel("Schedule time", { exact: true }).fill("2054-10-09T11:15");
    await dialog.getByRole("button", { name: "Save planned date" }).click();
    await expect(dialog).toBeHidden();

    // 11:15 in the workspace timezone (EDT, UTC-4), and the post is still a draft.
    const planned = await readPublication(request, auth.token, draft.id);
    expect(planned.status).toBe("draft");
    expect(new Date(planned.scheduled_at ?? "").toISOString()).toBe("2054-10-09T15:15:00.000Z");

    // The list refetches the new revision, so a second plan is not a conflict.
    await page.getByRole("button", { name: /^Actions for Phone plan/ }).click();
    await page.getByRole("menuitem", { name: "Plan on calendar" }).click();
    await expect(dialog.getByLabel("Publish time")).toHaveValue("11:15");
    await dialog.getByLabel("Publish time").fill("12:30");
    await dialog.getByRole("button", { name: "Save planned date" }).click();
    await expect(dialog).toBeHidden();
    await expect
      .poll(async () => (await readPublication(request, auth.token, draft.id)).scheduled_at)
      .toMatch(/^2054-10-09T16:30/);
    expect((await readPublication(request, auth.token, draft.id)).status).toBe("draft");
  });

  test("a picture dropped on a day starts that day's post", async ({ page, request }) => {
    await page.clock.setFixedTime(new Date("2054-09-30T12:00:00Z"));
    const auth = await registerUser(request, `calendar-drop-${randomUUID()}@example.com`);
    await createWorkspace(request, auth.token, "Drop planning");
    await authenticatePage(page, auth.token);
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.goto("/calendar");
    const day = page.locator('[data-calendar-day="2054-10-07"]');
    await expect(day).toBeVisible();
    const picture = (await readFile("assets/brand/apple-touch-icon.png")).toString("base64");
    const drag = (type: string) =>
      day.evaluate(
        (cell, { type, picture }) => {
          const data = new DataTransfer();
          const bytes = Uint8Array.from(atob(picture), (c) => c.charCodeAt(0));
          data.items.add(new File([bytes], "bowl.png", { type: "image/png" }));
          cell.dispatchEvent(
            new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data }),
          );
        },
        { type, picture },
      );
    await drag("dragover");
    await expect(page.getByTestId("file-drop-overlay")).toContainText("Wed, Oct 7");
    await drag("drop");
    await expect(page).toHaveURL(/\/\?date=2054-10-07$/);
    await expect(page.getByTestId("file-drop-overlay")).toHaveCount(0);
    await expect(
      page
        .getByTestId("text-thread-composer-content")
        .getByRole("button", { name: "Edit image", exact: true }),
    ).toBeVisible();
  });
});
