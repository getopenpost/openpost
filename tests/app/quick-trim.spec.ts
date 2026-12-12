import path from "node:path";
import { expect, test } from "@playwright/test";
import { authenticatePage, createWorkspace, registerUser } from "./helpers";

const demo = path.join(process.cwd(), "tests/app/fixtures/product-screenshots/study-sos-demo.mp4");

test.describe("quick trim", () => {
  test("Quick Cut links open Quick trim and keep their query", async ({ page }) => {
    await page.goto("/quick-cut?return=launch");
    await expect(page).toHaveURL(/\/video-editor\/new\?return=launch&preset=quick-trim$/u);
  });

  test("Quick trim places chosen videos back to back with keyframe snapping on", async ({
    page,
    request,
  }) => {
    test.setTimeout(180_000);
    const unique = Date.now().toString(36);
    const auth = await registerUser(request, `quick-trim-${unique}@example.com`);
    await createWorkspace(request, auth.token, "Quick trim E2E");
    await authenticatePage(page, auth.token);

    await page.goto("/video-editor/new?preset=quick-trim");
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Choose files", exact: true }).click();
    await (await chooser).setFiles([demo, demo]);

    await expect(page).toHaveURL(/\/video-editor\/[0-9a-f-]+\?storage=cloud$/u, {
      timeout: 120_000,
    });
    const timelineItems = page.locator("[data-timeline-item-id]");
    await expect(timelineItems).toHaveCount(2, { timeout: 60_000 });
    const [first, second] = await timelineItems.evaluateAll((clips) =>
      clips.map((clip) => clip.getBoundingClientRect()),
    );
    expect(Math.abs(first!.right - second!.left)).toBeLessThan(2);

    await page.getByRole("button", { name: "Timeline options", exact: true }).click();
    await expect(
      page.getByRole("menuitemcheckbox", { name: "Snap cuts to keyframes" }),
    ).toHaveAttribute("aria-checked", "true");
  });
});
