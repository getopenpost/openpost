import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { authenticatePage, createWorkspace, registerUser, assignBuiltInTheme } from "./helpers";

test.describe("theme management", () => {
  async function openPostsFromSidebar(page: Page) {
    await page
      .getByTestId("sidebar-workspace-navigation")
      .getByRole("link", { name: "Posts", exact: true })
      .click();
  }

  test("build a theme in Theme Studio, publish, restore, assign it, and return to Appearance", async ({
    page,
    request,
  }) => {
    const { token } = await registerUser(request, `theme-management-${randomUUID()}@example.com`);
    await createWorkspace(request, token, "Theme management");
    await authenticatePage(page, token);
    await page.goto("/settings?tab=branding");
    await page.getByRole("link", { name: "Open Theme Studio", exact: true }).click();
    await expect(page).toHaveURL(/\/themes$/);

    await page.getByRole("button", { name: "New theme", exact: true }).click();
    await page.getByRole("textbox", { name: "Theme name", exact: true }).fill("Client brand");
    await page.getByRole("radio", { name: "Flat", exact: true }).check();
    await page.getByRole("textbox", { name: "Brand color", exact: true }).fill("#2563eb");
    await page.getByRole("button", { name: "Create and edit", exact: true }).click();
    await expect(page).toHaveURL(/\/themes\/[0-9a-f-]+$/);
    // Entered by client navigation, so relative shell stylesheets must still reach the preview.
    await expect(page.getByTestId("theme-preview")).toHaveAttribute("aria-busy", "false");
    const themeID = new URL(page.url()).pathname.split("/").pop();

    // Essentials rewrite every token they own and keep the theme readable. One group is open at a time.
    await page.getByRole("button", { name: /^Background/ }).click();
    await expect(page.getByRole("radiogroup", { name: "Style", exact: true })).toHaveCount(0);
    await page.getByRole("radio", { name: "White", exact: true }).click();
    await expect(page.getByTestId("theme-editor-status")).toHaveText(/Unsaved changes/);
    await expect(page.getByText("Text and controls are readable in every scheme.")).toBeVisible();
    await page.getByRole("button", { name: "Publish", exact: true }).click();
    await expect(page.getByTestId("theme-editor-status")).toHaveText(/Published · revision 1/);
    const republish = page.waitForResponse(
      (response) => response.url().endsWith("/publish") && response.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Publish", exact: true }).click();
    expect((await republish).ok()).toBe(true);

    await page.getByRole("tab", { name: "Revisions", exact: true }).click();
    await expect(page.getByRole("button", { name: "Restore", exact: true }).first()).toBeVisible();
    // Restoring succeeds even when the follow-up theme read fails.
    const themePath = `/api/v1/themes/${themeID}`;
    await page.route(
      (url) => url.pathname === themePath,
      (route) =>
        route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({ detail: "Temporarily unavailable" }),
        }),
    );
    const restoration = page.waitForResponse(
      (response) => response.url().endsWith("/rollback") && response.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Restore", exact: true }).first().click();
    await page.getByRole("button", { name: "Restore revision", exact: true }).click();
    expect((await restoration).ok()).toBe(true);
    await page.unrouteAll({ behavior: "wait" });

    // Assign the theme to the workspace from the studio's workspace list.
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(page).toHaveURL(/\/themes$/);
    await page.getByRole("button", { name: "Theme for Theme management", exact: true }).click();
    await page.getByRole("option", { name: "Client brand", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "Theme for Theme management", exact: true }),
    ).toHaveText("Client brand");

    await page.goto("/settings?tab=appearance");
    await expect(page.getByRole("radio", { name: "Client brand", exact: true })).toBeChecked();
    await openPostsFromSidebar(page);
    await expect(page).toHaveURL(/\/publications(?:\?|$)/);
    await page.goBack();
    // A custom theme owns its colours, so the colour choice appears only once a style is chosen.
    await expect(page.getByRole("radiogroup", { name: "Color" })).toHaveCount(0);
    await page.getByRole("radio", { name: "Flat", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme-id", "flat-orange");
    await expect(page.getByRole("radio", { name: "Flat", exact: true })).toBeChecked();
    // Colour is a separate choice that keeps the style.
    await page.getByRole("radio", { name: "Green", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme-id", "flat-green");
    await expect(page.getByRole("radio", { name: "Flat", exact: true })).toBeChecked();
    await expect(page.getByRole("radio", { name: "Green", exact: true })).toBeChecked();
  });

  test("pointing at a theme shows it on the page and leaves the saved one alone", async ({
    page,
    request,
  }) => {
    const { token } = await registerUser(request, `theme-try-on-${randomUUID()}@example.com`);
    await createWorkspace(request, token, "Theme try-on");
    await authenticatePage(page, token);
    await page.goto("/settings?tab=appearance");
    const root = page.locator("html");
    const startTheme = () =>
      page.evaluate(() => {
        const kept = JSON.parse(localStorage.getItem("openpost-start-theme") ?? "{}");
        return Object.values<{ attributes: Record<string, string> }>(kept.schemes ?? {}).map(
          (scheme) => scheme.attributes["data-theme-id"],
        );
      });
    await expect.poll(startTheme).toEqual(["dither-orange"]);

    await page.getByRole("radio", { name: "Soft", exact: true }).hover();
    await expect(root).toHaveAttribute("data-theme-id", "soft-orange");
    // The saved theme is still the checked one, and says so while the mark is on the tried card.
    await expect(page.getByRole("radio", { name: "Dithered", exact: true })).toBeChecked();
    await expect(page.getByRole("radio", { name: "Dithered", exact: true })).toContainText(
      "Current",
    );
    expect(await startTheme()).toEqual(["dither-orange"]);
    await page.keyboard.press("Escape");
    await expect(root).toHaveAttribute("data-theme-id", "dither-orange");

    // The keyboard browses the same way, and moving on puts the saved theme back.
    await page.getByRole("radio", { name: "Dithered", exact: true }).focus();
    await page.keyboard.press("ArrowRight");
    await expect(root).toHaveAttribute("data-theme-id", "flat-orange");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await expect(root).toHaveAttribute("data-theme-id", "dither-orange");

    await page.reload();
    await expect(root).toHaveAttribute("data-theme-id", "dither-orange");
  });

  test.use({ hasTouch: true });
});

test.describe("profile theme continuity", () => {
  test.use({ serviceWorkers: "block" });

  test("public profiles retain the viewer's theme on direct entry and reload", async ({
    page,
    request,
  }) => {
    const { token } = await registerUser(request, `profile-theme-${randomUUID()}@example.com`);
    const workspace = await createWorkspace(request, token, "Profile theme");
    const response = await request.patch("/api/v1/auth/profile", {
      headers: { Authorization: `Bearer ${token}` },
      data: {
        display_name: "Publishing record",
        public_profile_enabled: true,
        public_profile_visible_fields: ["display_name", "activity"],
      },
    });
    expect(response.ok(), await response.text()).toBe(true);
    const me = await request.get("/api/v1/auth/me", {
      headers: { Authorization: `Bearer ${token}` },
    });
    const identity = await me.json();
    await assignBuiltInTheme(request, token, workspace.id, "soft-green");
    await authenticatePage(page, token);
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    await page.goto(`/u/${identity.username}`);
    await expect(
      page.getByRole("heading", { name: "Publishing record", exact: true }),
    ).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("data-theme-id", "soft-green");
    await expect(page.locator("html")).toHaveAttribute("data-theme-scheme", "light");
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme-id", "soft-green");
    await page.context().clearCookies();
    await page.goto(`/u/${identity.username}`);
    await expect(page.locator("html")).toHaveAttribute("data-theme-id", "dither-orange");
    await expect(
      page.getByRole("heading", { name: "Publishing record", exact: true }),
    ).toBeVisible();
  });

  test("anonymous app entry uses the default theme", async ({ page }) => {
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
      await page.goto("/login");
      await expect(page.locator("html")).toHaveAttribute("data-theme-id", "dither-orange");
      await expect(page.locator("html")).toHaveAttribute("data-theme-scheme", scheme);
      await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
    }
  });
});
