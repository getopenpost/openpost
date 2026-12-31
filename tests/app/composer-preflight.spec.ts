import { randomUUID } from "node:crypto";
import type { components } from "@openpost/api-contract";
import { expect, test } from "@playwright/test";
import {
  authenticatePage,
  createWorkspace,
  registerUser,
  clickComposerDeliveryAction,
} from "./helpers";
import { execute } from "./database";

for (const width of [1280, 390, 320]) {
  test("draft check at " + width, async ({ page, request }) => {
    const auth = await registerUser(request, `preflight-${randomUUID()}@example.com`);
    const workspace = await createWorkspace(request, auth.token, "Studio");
    const id = randomUUID();
    execute(
      `INSERT INTO social_accounts (id,workspace_id,slug,platform,account_id,account_username,access_token_encrypted,is_active) VALUES ('${id}','${workspace.id}','studio','linkedin','${id}','studio','',true)`,
    );
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({
      colorScheme: width === 390 ? "dark" : "light",
      reducedMotion: "reduce",
    });
    await page.route("**/api/v1/capabilities/resolve", (route) =>
      route.fulfill({
        json: {
          accounts: [
            {
              account_id: id,
              provider: "linkedin",
              profile: "short_text",
              output_profile: "linkedin.post",
              label: "LinkedIn post",
              segment_strategy: "join",
              text_limit: 3000,
              compatible: true,
              media: { min_count: 0, max_count: 9, allowed_mimes: [] },
              settings: [
                {
                  key: "first_comment",
                  type: "textarea",
                  scope: "segment",
                  control: "follow_up",
                  group: "conversation",
                  label: "First comment",
                  message_key: "publishing.setting.first_comment",
                  required: false,
                } satisfies components["schemas"]["SettingDefinition"],
              ],
              issues: [],
              active_constraints: {},
              immediate_readiness: { state: "healthy", publishable: true },
              scheduled_readiness: { state: "healthy", publishable: true },
            },
          ],
        },
      }),
    );
    await authenticatePage(page, auth.token);
    await page.goto("/");
    const editor = page.getByRole("textbox", { name: "Post text", exact: true });
    await editor.fill("We shipped! [INSERT LINK]");
    await expect(page.locator("#composer-destination-" + id)).toBeAttached();
    if (width === 320) await page.locator("html").evaluate((el) => (el.dir = "rtl"));
    let checks = 0;
    await page.route("**/api/v1/publications/preflight", async (route) => {
      const { draft } = route.request().postDataJSON();
      expect(draft.workspace_id).toBe(workspace.id);
      expect(draft.renditions[0].social_account_id).toBe(id);
      const segment_id = draft.segments[0].id;
      checks++;
      await route.fulfill({
        json: {
          fingerprint: "draft",
          ai_evaluated: true,
          findings: [
            {
              account_id: id,
              segment_id,
              severity: "warning",
              code: "unfinished_placeholder",
              field: "text",
            },
            {
              account_id: id,
              segment_id,
              severity: "warning",
              code: "missing_attachment",
              field: "media",
            },
            {
              account_id: id,
              segment_id,
              severity: "warning",
              code: "missing_first_comment",
              field: "first_comment",
            },
          ],
        },
      });
    });
    const check = page.getByRole("button", { name: "Check draft", exact: true });
    await check.focus();
    await page.keyboard.press("Enter");
    const warning = page.getByRole("button", { name: /Replace the placeholder/ });
    await expect(warning).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
    await page.screenshot({ path: test.info().outputPath("warnings.png") });
    await warning.press("Enter");
    await expect(
      page.getByTestId("composer-account-editor").getByRole("textbox", { name: "Post text" }),
    ).toBeFocused();
    const issues = page.getByTestId("composer-validation-control");
    await issues.click();
    await page.getByRole("button", { name: /You mention an attachment/ }).click();
    await expect(page.locator("#composer-variant-add-media")).toBeFocused();
    await issues.click();
    await page.getByRole("button", { name: /You mention a comment/ }).click();
    await expect(page.locator("#destination-setting-first_comment")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(checks).toBe(1);
    await clickComposerDeliveryAction(page, "Schedule");
    await expect(page.getByTestId("schedule-dialog-shell")).toBeVisible();
  });
}
