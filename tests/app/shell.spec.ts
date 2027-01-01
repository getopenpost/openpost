import { randomUUID } from "node:crypto";
import { expect, test, type ConsoleMessage, type Page } from "@playwright/test";
import { authenticatePage, createWorkspace, registerUser, expectPostText } from "./helpers";
import { expectNoSeriousAccessibilityViolations } from "./accessibility";
import { execute } from "./database";

test.describe("navigation organization", () => {
  test("Up next fetches only three posts and shows the full scheduled count", async ({
    page,
    request,
  }) => {
    const auth = await registerUser(request, `up-next-${randomUUID()}@example.com`);
    const workspace = await createWorkspace(request, auth.token, "Studio");
    execute(`INSERT INTO publications (id, workspace_id, created_by, title, source_content, status, scheduled_at, created_at)
      SELECT gen_random_uuid(), workspace_id, user_id, 'Launch ' || n, '', 'scheduled',
        now() + n * interval '1 day', now() - (60 - n) * interval '1 minute'
      FROM workspace_members CROSS JOIN generate_series(1, 60) AS n
      WHERE workspace_id = '${workspace.id}'`);
    await authenticatePage(page, auth.token);
    const scheduledPages: Promise<number>[] = [];
    page.on("response", (response) => {
      const url = new URL(response.url());
      if (
        url.pathname === "/api/v1/publications" &&
        url.searchParams.get("status") === "scheduled"
      ) {
        scheduledPages.push(response.json().then((items) => items.length));
      }
    });
    await page.goto("/accounts");
    const upcoming = page.getByTestId("sidebar-up-next");
    await expect(upcoming.getByLabel("60 scheduled")).toBeVisible();
    const posts = upcoming.getByRole("link");
    await expect(posts).toHaveCount(3);
    for (const [index, title] of ["Launch 1", "Launch 2", "Launch 3"].entries()) {
      await expect(posts.nth(index).getByText(title, { exact: true })).toBeVisible();
    }
    expect(await Promise.all(scheduledPages)).toEqual([3]);
  });

  test("navigation separates work, workspace management, and personal preferences", async ({
    page,
    request,
  }) => {
    const auth = await registerUser(request, `navigation-${randomUUID()}@example.com`);
    await createWorkspace(request, auth.token, "Navigation workspace");
    await authenticatePage(page, auth.token);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto("/publications");
    const workNavigation = page.getByTestId("sidebar-workspace-navigation");
    for (const name of [
      "Today",
      "Posts",
      "Inbox",
      "Analytics",
      "Ideas",
      "Studio",
      "Media",
      "Automations",
    ]) {
      await expect(workNavigation.getByRole("link", { name, exact: true })).toBeVisible();
    }
    const footerNavigation = page.getByTestId("sidebar-footer-navigation");
    for (const name of ["Accounts", "Settings"]) {
      await expect(footerNavigation.getByRole("link", { name, exact: true })).toBeVisible();
    }
    await expect(page.getByTestId("sidebar-new-post")).toHaveAccessibleName("New post");
    await page.getByTestId("profile-menu-trigger").click();
    await expect(
      page.getByRole("menuitem", { name: "Profile settings", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("menuitem", { name: "Profile & security", exact: true }),
    ).toHaveCount(0);
    await expect(page.getByRole("menuitem", { name: "Preferences", exact: true })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Help", exact: true })).toBeVisible();
    // The visible shortcut is part of the menu item's accessible name.
    await expect(page.getByRole("menuitem", { name: /^Send feedback\b/ })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Editors", exact: true })).toHaveCount(0);
    await page.getByRole("menuitem", { name: "Preferences", exact: true }).click();
    await expect(page).toHaveURL(/\/settings\?tab=preferences$/);
    await expect(page.getByText("Usage data sharing", { exact: true })).toBeVisible();
    const sounds = page.getByRole("switch", { name: "Interface sounds" });
    const checked = await sounds.getAttribute("aria-checked");
    await sounds.click();
    await expect(sounds).toHaveAttribute("aria-checked", checked === "true" ? "false" : "true");
    await page.getByTestId("workspace-menu-trigger").click();
    await expect(
      page.getByRole("menuitem", { name: "Connected accounts", exact: true }),
    ).toHaveCount(0);
    await page.keyboard.press("Escape");
    await footerNavigation.getByRole("link", { name: "Accounts", exact: true }).click();
    await expect(page).toHaveURL(/\/accounts$/);
    // URLs shaped like navigation labels open the route that owns them.
    await page.goto("/posts");
    await expect(page).toHaveURL(/\/publications$/);
    await page
      .getByRole("navigation", { name: "Post view" })
      .getByRole("link", { name: "Calendar", exact: true })
      .click();
    await expect(page).toHaveURL(/\/calendar$/);
    await page.goto("/media");
    await workNavigation.getByRole("link", { name: "Posts", exact: true }).click();
    await expect(page).toHaveURL(/\/calendar$/);
    await page.reload();
    await page
      .getByRole("navigation", { name: "Post view" })
      .getByRole("link", { name: "List", exact: true })
      .click();
    await expect(page).toHaveURL(/\/publications$/);
    const collapse = page.getByRole("button", {
      name: "Toggle sidebar",
      exact: true,
    });
    await collapse.focus();
    await page.keyboard.press("Enter");
    for (const name of ["Posts", "Inbox", "Analytics", "Media"]) {
      await expect(workNavigation.getByRole("link", { name, exact: true })).toBeVisible();
    }
    await workNavigation.getByRole("link", { name: "Media", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/media$/);
    expect(errors).toEqual([]);
  });
});

test.describe("not found", () => {
  const missingPath = "/route-that-openpost-does-not-have";

  function isExpectedMissingRouteError(message: string, locationURL = ""): boolean {
    if (message.includes(`Not found: ${missingPath}`)) return true;
    if (!message.includes("status of 404") || !locationURL) return false;
    try {
      return new URL(locationURL).pathname === missingPath;
    } catch {
      return false;
    }
  }

  function captureBrowserErrors(page: Page) {
    const errors: string[] = [];
    page.on("console", (message: ConsoleMessage) => {
      if (
        message.type() === "error" &&
        !isExpectedMissingRouteError(message.text(), message.location().url)
      ) {
        errors.push(message.text());
      }
    });
    page.on("pageerror", (error: Error) => {
      if (!isExpectedMissingRouteError(error.message)) errors.push(error.message);
    });
    return errors;
  }

  test("unknown documents return 404 with a complete recovery page", async ({ page, request }) => {
    const errors = captureBrowserErrors(page);
    const response = await page.goto(missingPath);

    expect(response?.status()).toBe(404);
    await expect(page.getByTestId("app-error-page")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Page not found" })).toBeFocused();
    await expectNoSeriousAccessibilityViolations(page);
    await expect(page.getByRole("link", { name: "OpenPost home" })).toBeVisible();
    await expect(page.getByRole("link", { name: "New post" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Posts" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Calendar" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Media" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Documentation" })).toHaveAttribute(
      "href",
      "https://openpo.st/docs/usage/",
    );
    await expect(page.getByRole("link", { name: "Contact support" })).toHaveCount(0);

    const reload = await page.reload();
    expect(reload?.status()).toBe(404);
    await expect(page.getByRole("heading", { name: "Page not found" })).toBeFocused();

    expect((await request.get("/publications/example")).status()).toBe(200);
    expect((await request.get("/calendar-export")).status()).toBe(404);
    for (const retiredPath of [
      // /accounts and /studio are first-class destinations now, not retired paths.
      "/accounts/setup",
      "/activity",
      "/engagement",
      "/messages",
      "/notifications",
      "/video-studio",
    ]) {
      expect((await request.get(retiredPath)).status(), retiredPath).toBe(404);
    }
    expect(errors).toEqual([]);
  });
});

test.describe("chunk recovery navigation", () => {
  test("one dropped app entry download recovers without asking", async ({ page }) => {
    const entry = "**/_app/immutable/entry/app.*.js";
    let drops = 0;
    await page.route(entry, (route) => {
      drops++;
      return drops === 1 ? route.abort("failed") : route.continue();
    });
    await page.goto("/login");
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
    expect(drops).toBeGreaterThan(1);
    expect(await page.evaluate(() => sessionStorage.getItem("openpost:startup-tries"))).toBeNull();
  });

  test("a failed app entry download offers a manual retry before client hooks load", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    const entry = "**/_app/immutable/entry/app.*.js";
    let loads = 0;
    page.on("request", (request) => {
      if (request.isNavigationRequest()) loads++;
    });
    let dropped = true;
    await page.route(entry, (route) => (dropped ? route.abort("failed") : route.continue()));
    await page.goto("/login");
    const fallback = page.getByTestId("app-startup-error");
    await expect(
      fallback.getByRole("heading", { name: "OpenPost could not show this page" }),
    ).toBeVisible();
    const retry = fallback.getByRole("button", { name: "Try again" });
    await expect(retry).toBeFocused();
    expect(loads).toBe(3);
    dropped = false;
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
    await expect(fallback).toHaveCount(0);
  });

  test("a persistent route import failure stops at a visible error", async ({ page }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    await page.goto("/login");
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();

    let failedAsset = "";
    let forgotNavigationCount = 0;
    await page.route("**/forgot-password", async (route) => {
      if (route.request().isNavigationRequest()) forgotNavigationCount++;
      await route.continue();
    });
    await page.route("**/_app/immutable/nodes/*.js", async (route) => {
      const request = route.request();
      const pathname = new URL(request.url()).pathname;
      // Pages preload these files, so an import can follow a dropped preload: drop both.
      // Recovery then asks with fetch whether the server still has the file, and it does.
      if (forgotNavigationCount > 0 && request.resourceType() !== "fetch") {
        failedAsset ||= pathname;
        if (failedAsset === pathname) {
          await route.abort("failed");
          return;
        }
      }
      await route.continue();
    });

    await page.goto("/forgot-password");
    await expect.poll(() => forgotNavigationCount, { timeout: 15_000 }).toBe(4);
    await expect(
      page.getByRole("heading", { name: /^(OpenPost could not show this page|Internal Error)$/ }),
    ).toBeVisible({ timeout: 30_000 });
    expect(forgotNavigationCount).toBe(4);
  });
});

test.describe("load recovery", () => {
  test("accepted invitations retry workspace refresh without consuming the token again", async ({
    page,
    request,
  }) => {
    const unique = Date.now().toString(36);
    const inviteEmail = `invite-refresh-recovery-${unique}@example.com`;
    const auth = await registerUser(request, inviteEmail);
    const workspace = (await createWorkspace(
      request,
      auth.token,
      "Invite Refresh Recovery E2E",
    )) as {
      id: string;
    };
    await authenticatePage(page, auth.token);

    // Invitation refresh goes through app bootstrap, not the workspaces list.
    // The initial page-load bootstrap carries no preference and must pass;
    // only the refresh (preferred_workspace_id set) fails until retried.
    // Both the initial attempt and its one automatic retry fail so the error
    // surfaces instead of being absorbed.
    let allowWorkspaceRefresh = false;
    await page.route("**/api/v1/app/bootstrap?**", async (route) => {
      const preferred = new URL(route.request().url()).searchParams.get("preferred_workspace_id");
      if (!preferred || allowWorkspaceRefresh) {
        await route.continue();
        return;
      }
      await route.fulfill({
        status: 503,
        contentType: "application/problem+json",
        json: { title: "Unavailable", status: 503 },
      });
    });

    let acceptanceRequests = 0;
    await page.route("**/api/v1/workspace-invitations/preview**", async (route) => {
      await route.fulfill({
        contentType: "application/json",
        json: {
          workspace_name: "Invite Refresh Recovery E2E",
          inviter_name: "Workspace Owner",
          email: inviteEmail,
          role: "editor",
          status: "pending",
        },
      });
    });
    await page.route("**/api/v1/workspace-invitations/accept", async (route) => {
      acceptanceRequests++;
      await route.fulfill({
        contentType: "application/json",
        json: {
          workspace_id: workspace.id,
          workspace_name: "Invite Refresh Recovery E2E",
          role: "editor",
          accepted: true,
        },
      });
    });

    await page.goto("/invite?token=consumed-token-0001");

    await expect(
      page.getByRole("heading", { level: 1, name: "Join Invite Refresh Recovery E2E" }),
    ).toBeVisible();
    expect(acceptanceRequests).toBe(0);
    await page.getByRole("button", { name: "Join workspace" }).click();

    await expect(
      page.getByRole("heading", { level: 1, name: "You joined Invite Refresh Recovery E2E" }),
    ).toBeVisible();
    await expect(page.getByTestId("invite-error")).toHaveCount(0);
    const refreshError = page.getByTestId("invite-workspace-refresh-error");
    await expect(refreshError).toBeVisible();
    await expect(page.getByRole("link", { name: "Open workspace" })).toHaveCount(0);

    allowWorkspaceRefresh = true;
    await refreshError.getByRole("button", { name: "Try again" }).click();

    await expect(refreshError).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Open workspace" })).toBeVisible();
    expect(acceptanceRequests).toBe(1);
  });
});

test.describe("notifications read state", () => {
  test("notification status, count and filters agree after reading and reload", async ({
    page,
    request,
  }) => {
    const email = `notification-state-${randomUUID()}@example.com`;
    const { token } = await registerUser(request, email);
    const workspace = await createWorkspace(request, token, "Audit notification state");
    const notificationID = randomUUID();
    // Seed a stored event, without triggering a provider or external delivery.
    execute(`INSERT INTO user_notifications (id, user_id, workspace_id, type, title, body, created_at)
       SELECT '${notificationID}', id, '${workspace.id}', 'post_published', 'Audit read state', 'Synthetic stored notification.', now()
       FROM users WHERE email = '${email}';`);
    await authenticatePage(page, token);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto("/inbox/notifications");
    const inbox = page.getByRole("region", { name: "Notifications", exact: true });
    const bell = page.getByTestId("app-sidebar").getByTestId("sidebar-notifications");
    const row = page.locator(`[data-notification-id="${notificationID}"]`);
    const filters = inbox.getByRole("group", { name: "Filter notifications by read status" });
    // The Unread tab carries the unread count and is the default filter.
    const unreadTab = filters.getByRole("button", { name: /^Unread/ });
    await expect(row).toBeVisible();
    await expect(unreadTab).toHaveAccessibleName("Unread 1");
    await expect(unreadTab).toHaveAttribute("aria-pressed", "true");
    await expect(bell).toHaveAccessibleName("Notifications, 1 unread");
    await expect(row).toHaveAttribute("data-unread", "true");
    await row.getByRole("button", { name: "Mark as read", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(unreadTab).toHaveAccessibleName("Unread");
    await expect(bell).toHaveAccessibleName("Notifications, 0 unread");
    await expect(page.getByRole("button", { name: "Mark all read", exact: true })).toBeDisabled();
    await expect(row).toBeHidden();
    await expect(unreadTab).toBeFocused();
    await expect(
      page.getByRole("heading", { name: "No notifications match this filter" }),
    ).toBeVisible();
    await filters.getByRole("button", { name: "Read", exact: true }).click();
    await expect(row).toHaveAttribute("data-unread", "false");

    await page.evaluate((value) => localStorage.setItem("mode-watcher-mode", value), "light");
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.reload();
    await expect(page.locator("html")).not.toHaveClass(/dark/);
    await expect(unreadTab).toHaveAttribute("aria-pressed", "true");
    await expect(row).toBeHidden();
    await expect(unreadTab).toHaveAccessibleName("Unread");
    await expect(bell).toHaveAccessibleName("Notifications, 0 unread");
    await filters.getByRole("button", { name: "Read", exact: true }).click();
    await expect(row).toBeVisible();
    await filters.getByRole("button", { name: "All", exact: true }).click();
    await expect(row).toHaveAttribute("data-unread", "false");
    expect(errors).toEqual([]);
  });
});

test.describe("workspace switcher", () => {
  // The create-flow half of this selection race was fixed by decoupling workspace
  // selection from dialog mount state in create-workspace-dialog.svelte (the
  // selection guard now checks only the actor identity, so bootstrap-invalidation
  // remounts mid-flight no longer abort selection). Re-enabled to prove it end to end.
  test("workspace switcher creates and selects a workspace", async ({ page, request }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    const unique = Date.now().toString(36);
    const email = `workspace-create-${unique}@example.com`;
    const firstName = `Personal ${unique}`;
    const newName = `Project ${unique}`;

    const auth = await registerUser(request, email);
    await createWorkspace(request, auth.token, firstName);

    await authenticatePage(page, auth.token);
    await page.goto("/");

    const workspaceButton = page
      .getByRole("button", { name: new RegExp(`${firstName}|${newName}`) })
      .first();
    await expect(workspaceButton).toBeVisible();
    await page.reload();
    await expect(workspaceButton).toContainText(firstName);

    await workspaceButton.click();
    await page.getByRole("menuitem", { name: "Create workspace" }).click();

    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: "Create workspace" })).toBeVisible();
    await dialog.getByLabel("Workspace name").fill(newName);

    // The server accepted the request, but the client only saw a gateway error.
    let acceptedID = "";
    await page.route("**/api/v1/workspaces", async (route) => {
      if (route.request().method() !== "POST" || acceptedID) return route.continue();
      const saved = await route.fetch();
      expect(saved.ok()).toBe(true);
      acceptedID = (await saved.json()).id;
      await route.fulfill({ status: 502, json: { detail: "Gateway timeout" } });
    });
    await dialog.getByRole("button", { name: "Create workspace" }).click();
    await expect(
      dialog.getByText(
        "Could not create the workspace. The server had a problem. Try again in a moment.",
      ),
    ).toBeVisible();
    const createResponse = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return url.pathname === "/api/v1/workspaces" && response.request().method() === "POST";
    });
    await dialog.getByRole("button", { name: "Create workspace" }).click();
    expect(await (await createResponse).json()).toMatchObject({ id: acceptedID });

    await expect(dialog).toBeHidden();
    await expect(workspaceButton).toContainText(newName);

    await workspaceButton.click();
    await expect(page.getByRole("menuitem", { name: new RegExp(newName) })).toBeVisible();
    await page.getByRole("menuitem", { name: new RegExp(firstName) }).click();
    await expect(workspaceButton).toContainText(firstName);
    await page
      .getByTestId("sidebar-workspace-navigation")
      .getByRole("link", { name: "Inbox", exact: true })
      .click();
    await expect(page).toHaveURL(/\/inbox\/engagement/);
    await expect(
      page.getByRole("heading", { name: "No comments or replies yet", exact: true }),
    ).toBeVisible();
    await workspaceButton.click();
    await expect(page.getByRole("menuitem", { name: new RegExp(newName) })).toBeVisible();
    await page.getByRole("menuitem", { name: new RegExp(newName) }).click();
    await expect(workspaceButton).toContainText(newName);
    await page.reload();
    await expect(workspaceButton).toContainText(newName);
    await workspaceButton.click();
    await expect(page.getByRole("menuitem", { name: new RegExp(firstName) })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: new RegExp(newName) })).toBeVisible();
    await page.keyboard.press("Escape");

    await page.evaluate((value) => localStorage.setItem("mode-watcher-mode", value), "light");
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.reload();
    await expect(page.locator("html")).not.toHaveClass(/dark/);
    const trigger = workspaceButton;
    await expect(trigger).toBeVisible();
    await trigger.focus();
    await page.keyboard.press("Enter");

    await expect(page.getByRole("menuitem", { name: new RegExp(firstName) })).toBeVisible();
    const createdItem = page.getByRole("menuitem", { name: new RegExp(newName) });
    await expect(createdItem).toBeVisible();
    await page.keyboard.press("Home");
    await page.keyboard.press("ArrowDown");

    await expect(createdItem).toBeFocused();
    await expect(createdItem).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toBeHidden();
    await expect(trigger).toBeFocused();
    expect(pageErrors).toEqual([]);
  });

  test("dirty composer workspace switches can stay, save to the origin, or discard", async ({
    page,
    request,
  }) => {
    const unique = Date.now().toString(36);
    const auth = await registerUser(request, `workspace-composer-${unique}@example.com`);
    const first = (await createWorkspace(request, auth.token, `Origin ${unique}`)) as {
      id: string;
      name: string;
    };
    const second = (await createWorkspace(request, auth.token, `Target ${unique}`)) as {
      id: string;
      name: string;
    };

    await authenticatePage(page, auth.token);
    await page.addInitScript((workspace) => {
      localStorage.setItem("openpost_current_workspace", JSON.stringify(workspace));
    }, first);

    const draftWrites: Array<{ workspace_id?: string; source_text?: string }> = [];
    let draftAttempt = 0;
    let releaseDraftResponse!: () => void;
    const draftResponseGate = new Promise<void>((resolveDraft) => {
      releaseDraftResponse = resolveDraft;
    });
    await page.route("**/api/v1/publications", async (route) => {
      if (route.request().method() !== "POST") {
        await route.continue();
        return;
      }
      draftAttempt += 1;
      draftWrites.push(
        route.request().postDataJSON() as {
          workspace_id?: string;
          source_text?: string;
        },
      );
      if (draftAttempt === 1) {
        await draftResponseGate;
        await route.fulfill({
          status: 503,
          contentType: "application/problem+json",
          json: {
            title: "Draft unavailable",
            status: 503,
            detail: "Temporary save failure",
          },
        });
        return;
      }
      await route.fulfill({
        contentType: "application/json",
        json: {
          id: "workspace-switch-publication",
          workspace_id: route.request().postDataJSON()?.workspace_id,
          revision: 1,
          title: "",
          content_profile: "short_text",
          source_text: route.request().postDataJSON()?.source_text ?? "",
          status: "draft",
          renditions: [],
        },
      });
    });

    await page.goto("/");
    const composer = page.getByTestId("text-thread-composer-shell");
    const textarea = composer.getByRole("textbox", { name: "Post text" });
    await expect(textarea).toBeVisible();
    const workspaceButton = page
      .getByRole("button", { name: new RegExp(`${first.name}|${second.name}`) })
      .first();
    await expect(workspaceButton).toContainText(first.name);

    await textarea.fill("Keep this exact draft");
    await workspaceButton.click();
    await page.getByRole("menuitem", { name: new RegExp(second.name) }).click();
    const switchDialog = page.getByTestId("composer-workspace-switch-dialog");
    await expect(switchDialog).toBeVisible();
    await expect(switchDialog).toContainText(second.name);
    await switchDialog.getByRole("button", { name: "Stay here" }).click();
    await expect(switchDialog).toBeHidden();
    await expect(workspaceButton).toContainText(first.name);
    await expectPostText(textarea, "Keep this exact draft");
    await textarea.fill("Keep this exact draft after staying");

    await workspaceButton.click();
    await page.getByRole("menuitem", { name: new RegExp(second.name) }).click();
    await switchDialog.getByRole("button", { name: "Save draft" }).click();
    releaseDraftResponse();
    await expect(switchDialog).toBeVisible();
    // A 5xx problem detail is internal; the dialog names what failed and what to do.
    await expect(switchDialog.getByRole("alert")).toHaveText(
      "The draft was not saved. The server had a problem. Try again in a moment.",
    );
    await expect(workspaceButton).toContainText(first.name);
    await expectPostText(textarea, "Keep this exact draft after staying");
    await switchDialog.getByRole("button", { name: "Save draft" }).click();
    await expect(switchDialog).toBeHidden();
    await expect(workspaceButton).toContainText(second.name);
    await expectPostText(textarea, "");
    expect(draftWrites).toHaveLength(2);
    for (const draftWrite of draftWrites) {
      expect(draftWrite).toEqual(
        expect.objectContaining({
          workspace_id: first.id,
          source_text: "Keep this exact draft after staying",
        }),
      );
    }
    await expect(page).toHaveURL(/\/$/);

    await textarea.fill("Discard only after confirmation");
    await workspaceButton.click();
    await page.getByRole("menuitem", { name: new RegExp(first.name) }).click();
    await expect(switchDialog).toBeVisible();
    await switchDialog.getByRole("button", { name: "Discard and switch" }).click();
    await expect(switchDialog).toBeHidden();
    await expect(workspaceButton).toContainText(first.name);
    await expectPostText(textarea, "");
    expect(draftWrites).toHaveLength(2);
  });
});

test.describe("locale", () => {
  test.use({ locale: "ru-RU" });

  test("a saved language takes precedence over the browser language", async ({
    page,
    context,
    baseURL,
  }) => {
    await context.addCookies([{ name: "PARAGLIDE_LOCALE", value: "sk", url: baseURL! }]);
    await page.goto("/login");
    await expect(page.getByRole("heading", { name: "Prihlásenie", exact: true })).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.locator("html")).toHaveAttribute("lang", "sk");
  });
});

test.describe("diagnostics isolation", () => {
  test("browser test servers disable external diagnostics", async ({ request }) => {
    const response = await request.get("/api/v1/diagnostics/public-config");
    expect(response.ok()).toBe(true);
    expect(await response.json()).toMatchObject({ enabled: false });
  });
});
