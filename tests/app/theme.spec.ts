import { randomUUID } from "node:crypto";
import { deflateRawSync } from "node:zlib";
import { expect, test, type Page } from "@playwright/test";
import { defaultTheme } from "../../packages/ui/src/lib/themes/builtins/default";
import { authenticatePage, createWorkspace, registerUser, assignBuiltInTheme } from "./helpers";

// What ui.openpo.st writes.
function themeFile({ name, canvas }: { name: string; canvas?: string }) {
  const theme = structuredClone(defaultTheme);
  if (canvas) theme.schemes.light!.colors.canvas = canvas;
  return { format: "openpost-theme", version: 1, theme: { ...theme, id: "my-theme", name } };
}

function themeCode(theme: { name: string; canvas?: string }) {
  return deflateRawSync(JSON.stringify(themeFile(theme))).toString("base64url");
}

test.describe("theme management", () => {
  async function openPostsFromSidebar(page: Page) {
    await page
      .getByTestId("sidebar-workspace-navigation")
      .getByRole("link", { name: "Posts", exact: true })
      .click();
  }

  test("a theme made on ui.openpo.st is tried on, saved, replaced and removed", async ({
    page,
    request,
  }) => {
    const { token } = await registerUser(request, `theme-import-${randomUUID()}@example.com`);
    await createWorkspace(request, token, "Theme import");
    await authenticatePage(page, token);
    const html = page.locator("html");
    const dialog = page.getByRole("dialog", { name: "Import theme", exact: true });
    const card = (name: string) => page.getByRole("radio", { name, exact: true });

    // The link the site opens. Its theme is on the page at once, and saved only when asked.
    await page.goto(`/settings?tab=appearance#theme=${themeCode({ name: "Client brand" })}`);
    await expect(dialog).toBeVisible();
    await expect(html).toHaveAttribute("data-theme-id", "import");
    await expect(page).toHaveURL(/\/settings\?tab=appearance$/);
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(html).toHaveAttribute("data-theme-id", "dither-orange");
    await expect(card("Client brand")).toHaveCount(0);

    // The same theme, brought in by hand.
    await page.getByRole("button", { name: "Import theme", exact: true }).click();
    const link = dialog.getByRole("textbox", { name: "Or paste a link", exact: true });
    await link.fill("https://ui.openpo.st/#theme=nonsense");
    await dialog.getByRole("button", { name: "Import", exact: true }).click();
    await expect(dialog.getByText("This is not an OpenPost theme.")).toBeVisible();
    await dialog.getByTestId("theme-import-file").setInputFiles({
      name: "client-brand.openpost-theme.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(themeFile({ name: "Client brand" }))),
    });
    await dialog.getByRole("button", { name: "Add theme", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(card("Client brand")).toBeChecked();
    const themeID = await html.getAttribute("data-theme-id");
    expect(themeID).toMatch(/^[0-9a-f-]{36}$/);

    // A second theme cannot take the name of the first one.
    await page.goto(`/settings?tab=appearance#theme=${themeCode({ name: "client brand" })}`);
    const name = dialog.getByRole("textbox", { name: "Name", exact: true });
    await expect(name).toHaveValue("client brand 2");
    await name.fill("CLIENT BRAND");
    await expect(dialog.getByText("Another theme has this name.")).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Add theme", exact: true })).toBeDisabled();

    // A changed copy comes back with the id it left with and takes the place of the original.
    await page.goto(
      `/settings?tab=appearance#theme=${themeCode({ name: "Client rebrand", canvas: "#fff7ed" })}&id=${themeID}`,
    );
    await expect(dialog.getByRole("button", { name: "Save as", exact: true })).toHaveText(
      "Replace Client brand",
    );
    await dialog.getByRole("button", { name: "Replace", exact: true }).click();
    await expect(card("Client rebrand")).toBeChecked();
    await page.reload();
    await expect(card("Client rebrand")).toBeChecked();
    await expect(html).toHaveAttribute("data-theme-revision", "2");
    await expect(html).toHaveCSS("--background", "#fff7ed");

    // Old Theme Studio addresses lead to where the organization's themes are kept.
    await page.goto(`/themes/${themeID}`);
    await expect(page).toHaveURL(/\/settings\?tab=branding$/);
    const row = page.locator(`[data-theme-row="${themeID}"]`);
    const menu = row.getByRole("button", { name: "More actions: Client rebrand", exact: true });
    await menu.click();
    await expect(page.getByRole("menuitem", { name: /^Delete/ })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await page.keyboard.press("Escape");
    const download = page.waitForEvent("download");
    await menu.click();
    await page.getByRole("menuitem", { name: "Download", exact: true }).click();
    expect((await download).suggestedFilename()).toBe("client-rebrand.openpost-theme.json");

    await page.getByRole("button", { name: "Theme for Theme import", exact: true }).click();
    await page.getByRole("option", { name: /^Organization default/ }).click();
    await expect(row).toContainText("Not used yet");
    await expect(html).toHaveAttribute("data-theme-id", "dither-orange");
    await menu.click();
    await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
    await page.getByRole("button", { name: "Delete theme", exact: true }).click();
    await expect(row).toHaveCount(0);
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
