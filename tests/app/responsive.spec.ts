import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { execute } from "./database";
import { authenticatePage, createPublication, createWorkspace, registerUser } from "./helpers";

// One phone-width sweep owns horizontal-overflow coverage for the app, so the
// journey specs test behavior at their natural size instead of width matrices.
const phone = { width: 320, height: 800 };

const publicRoutes = ["/login", "/register", "/forgot-password"];

const workspaceRoutes = [
  "/",
  "/calendar",
  "/publications",
  "/publications?tab=drafts",
  "/publications/:publication",
  "/analytics",
  "/ideas",
  "/prompts",
  "/templates",
  "/media",
  "/inbox/engagement",
  "/inbox/messages",
  "/inbox/notifications",
  "/workflows",
  "/workflows/reposts",
  "/workflows/copies",
  "/workflows/connections",
  "/accounts",
  "/settings",
  "/settings?tab=schedule",
  "/settings?tab=security",
  "/video-editor",
  "/image-editor",
  "/video-editor/new?preset=quick-trim",
];

async function expectNoHorizontalOverflow(page: Page, route: string) {
  await expect(page.locator("main").first(), route).toBeVisible();
  await expect(page.getByTestId("page-loading"), route).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth), {
      message: `${route} scrolls horizontally`,
    })
    .toBeLessThanOrEqual(0);
}

for (const colorScheme of ["light"] as const) {
  test.describe(`${colorScheme} phone layout`, () => {
    test.use({ colorScheme, viewport: phone, hasTouch: true, reducedMotion: "reduce" });

    test("public entry pages fit a 320px phone", async ({ page }) => {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      for (const route of publicRoutes) {
        await page.goto(route);
        await expectNoHorizontalOverflow(page, route);
      }
      expect(errors).toEqual([]);
    });

    test("workspace pages fit a 320px phone", async ({ page, request }) => {
      test.setTimeout(180_000);
      const { token } = await registerUser(request, `responsive-${randomUUID()}@example.com`);
      const workspace = await createWorkspace(request, token, "Responsive sweep");
      const publication = await createPublication(
        request,
        token,
        workspace.id,
        "A launch note that should read well on a phone.",
      );
      await authenticatePage(page, token);
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      for (const template of workspaceRoutes) {
        const route = template.replace(":publication", publication.id);
        const separator = route.includes("?") ? "&" : "?";
        await page.goto(`${route}${separator}workspace=${workspace.id}`);
        await expectNoHorizontalOverflow(page, route);
        if (route === "/settings?tab=schedule") {
          const days = page.getByRole("group", { name: "Active days" });
          await expect(days.getByRole("button").last()).toBeInViewport({ ratio: 1 });
        }
      }
      expect(errors).toEqual([]);
    });

    test("buttons under a panel keep their whole label in enlarged text", async ({
      page,
      request,
    }) => {
      const { token } = await registerUser(request, `enlarged-${randomUUID()}@example.com`);
      const workspace = await createWorkspace(request, token, "Enlarged text");
      for (const platform of ["mastodon", "bluesky"])
        execute(`INSERT INTO social_accounts (id, workspace_id, slug, platform, account_id, account_username, access_token_encrypted, granted_scopes, is_active, created_at)
          VALUES ('${randomUUID()}', '${workspace.id}', '${platform}-enlarged', '${platform}', '42', 'studio', '\\x00', '', true, now());`);
      await authenticatePage(page, token);
      await page.goto(`/workflows/copies?workspace=${workspace.id}`);
      await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
      await page.getByRole("button", { name: "Choose accounts" }).click();
      const panel = page.getByRole("dialog", { name: "Copy new posts" });
      for (const name of ["Cancel", "Start copying"]) {
        const action = panel.getByRole("button", { name, exact: true });
        await action.scrollIntoViewIfNeeded();
        await expect(action).toBeInViewport({ ratio: 1 });
        // Text for screen readers is one pixel wide on purpose.
        const cut = await action.evaluate((button) =>
          [button, ...button.querySelectorAll("*")].some((part) => {
            const { overflowX, visibility } = getComputedStyle(part);
            return (
              overflowX !== "visible" &&
              visibility === "visible" &&
              part.clientWidth > 1 &&
              part.scrollWidth > part.clientWidth + 1
            );
          }),
        );
        expect(cut, `${name} is cut`).toBe(false);
      }
    });
  });
}
