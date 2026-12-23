import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { authenticatePage, createWorkspace, expectPostText, registerUser } from "./helpers";

test("rewrites a paragraph in place, keeps it as one undo step and puts it back", async ({
  page,
  request,
}) => {
  const auth = await registerUser(request, `rewrite-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, auth.token, "Rewrite in place");
  await authenticatePage(page, auth.token);
  await page.route("**/api/v1/post-builder/status", (route) =>
    route.fulfill({ json: { rewrite: true } }),
  );
  const asked: Record<string, unknown>[] = [];
  let answer = () => {};
  await page.route("**/api/v1/post-builder/rewrite", async (route) => {
    asked.push(route.request().postDataJSON());
    await new Promise<void>((resolve) => (answer = resolve));
    await route.fulfill({
      json: {
        versions: [
          { text: "The new kiln is running.", fits: true },
          { text: "The new kiln works.", fits: true },
        ],
        model: "stand-in",
      },
    });
  });
  await page.goto("/");

  const before = "Big news 🎉\n\nWe are happy to say that the new kiln is up and running.";
  const editor = page.getByRole("textbox", { name: "Post text", exact: true });
  const bar = page.getByRole("toolbar", { name: "Rewrite", exact: true });
  await editor.fill(before);
  await expect(page).toHaveURL(/\/publications\//);
  await editor.press("ControlOrMeta+End");
  // The test browser reports Windows, whose shortcuts use Control.
  await editor.press("Control+j");
  await expect(bar.getByRole("button", { name: "Shorter", exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect.poll(() => asked.length).toBe(1);
  expect(asked[0]).toMatchObject({
    workspace_id: workspace.id,
    intent: "shorter",
    before: "Big news 🎉\n\n",
    selection: "We are happy to say that the new kiln is up and running.",
    after: "",
  });
  answer();

  await bar.getByRole("button", { name: "Next", exact: true }).click();
  await expect(editor.locator(".post-change-new").first()).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(bar).toHaveCount(0);
  await expectPostText(editor, "Big news 🎉\n\nThe new kiln works.");
  await editor.press("ControlOrMeta+z");
  await expectPostText(editor, before);

  await editor.press("ControlOrMeta+End");
  await editor.press("Control+j");
  await page.keyboard.press("Enter");
  await expect.poll(() => asked.length).toBe(2);
  answer();
  await expect(bar.getByRole("button", { name: "Keep", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(bar).toHaveCount(0);
  await expectPostText(editor, before);
});
