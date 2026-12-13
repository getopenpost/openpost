import { execute } from "./database";
import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { authenticatePage, createPublication, createWorkspace, registerUser } from "./helpers";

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
    await expect(datedChip).toHaveAttribute("title", /Draft, not scheduled/);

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
    await dialog.getByLabel("Date").fill("2054-10-09");
    await dialog.getByLabel("Time").fill("11:15");
    await dialog.getByRole("button", { name: "Plan", exact: true }).click();
    await expect(dialog).toBeHidden();
    const keyboardPlanned = await readPublication(request, auth.token, dated.id);
    expect(keyboardPlanned.status).toBe("draft");
    expect(new Date(keyboardPlanned.scheduled_at ?? "").toISOString()).toBe(
      "2054-10-09T11:15:00.000Z",
    );
  });
});
