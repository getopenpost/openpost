import { expect, test, type Page } from "@playwright/test";
import {
  addWorkspaceMember,
  authenticatePage,
  createWorkspace,
  password,
  registerUser,
} from "./helpers";
import { createHmac } from "node:crypto";

async function submitPassword(page: Page, email: string) {
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

test.describe("account lifecycle", () => {
  test("users can change passwords, export data, and permanently delete their account", async ({
    page,
    request,
  }) => {
    const unique = Date.now().toString(36);
    const email = `account-lifecycle-${unique}@example.com`;
    const replacementPassword = "replacement-password-456";
    const auth = await registerUser(request, email);
    await createWorkspace(request, auth.token, "Account Lifecycle E2E");
    await authenticatePage(page, auth.token);
    await page.goto("/settings?tab=security");

    await expect(page.getByRole("heading", { name: "Password and account data" })).toBeVisible();
    await page
      .getByRole("button", { name: /Change password/ })
      .first()
      .click();
    await page.locator("#account-current-password").fill(password);
    await page.locator("#account-new-password").fill(replacementPassword);
    await page.locator("#account-confirm-password").fill(replacementPassword);
    await page
      .locator("form")
      .filter({ has: page.locator("#account-current-password") })
      .getByRole("button", { name: "Change password" })
      .click();
    await expect(page.getByText(/Password changed\./)).toBeVisible();

    await page
      .getByRole("button", { name: /Download your data/ })
      .first()
      .click();
    await page.locator("#export-password").fill(replacementPassword);
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download JSON export" }).click();
    await expect((await download).suggestedFilename()).toMatch(
      /^openpost-account-export-\d{4}-\d{2}-\d{2}\.json$/,
    );
    await expect(page.getByText("Your account export was downloaded.")).toBeVisible();

    await page.getByRole("button", { name: "Review account deletion" }).click();
    const dialog = page.getByRole("dialog", {
      name: "Permanently delete your account?",
    });
    await expect(dialog).toBeVisible();
    const deleteButton = dialog.getByRole("button", {
      name: "Delete account permanently",
    });
    await expect(deleteButton).toBeDisabled();
    await dialog.getByLabel("Type your account email to confirm").fill(email);
    await dialog.getByLabel("Current password").fill(replacementPassword);
    await expect(deleteButton).toBeEnabled();
    await deleteButton.click();
    await expect(page).toHaveURL(/\/account-deleted$/);
    await expect(page.getByRole("heading", { name: "Your account was deleted" })).toBeVisible();

    const me = await page.context().request.get("/api/v1/auth/me");
    expect(me.status()).toBe(401);
  });
});

test.describe("auth onboarding", () => {
  test("email signup confirms a six-digit code before onboarding", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const email = "verify-person@example.com";
    const purchaseChoiceToken = "choice-team-annual";
    const user = {
      id: "user-verified",
      email,
      email_verified: true,
      username: "verify-person",
      display_name: "verify-person",
      avatar_url: "",
      is_admin: false,
      is_managed: false,
      managed_organization_name: "",
      has_password: true,
      legal_acceptance_required: false,
      public_profile_enabled: false,
      created_at: "2026-08-03T12:00:00Z",
    };

    await page.route("**/api/v1/auth/config", (route) =>
      route.fulfill({
        json: {
          registration_enabled: true,
          password_reset_enabled: true,
          email_verification_required: true,
          legal_acceptance_required: false,
          purchase_choice_required: true,
        },
      }),
    );
    await page.route("**/api/v1/auth/oidc/providers", (route) => route.fulfill({ json: [] }));
    await page.route("**/api/v1/billing/purchase-choice", async (route) => {
      const body = route.request().postDataJSON();
      expect(body).toMatchObject({
        plan_id: "team",
        billing_period: "annual",
      });
      await route.fulfill({
        json: {
          token: purchaseChoiceToken,
          plan_id: "team",
          plan_name: "Team",
          billing_period: "annual",
          list_price_usd: 590,
          trial_days: 14,
          card_required: true,
          due_today_usd: 0,
          catalog_version: "2026-09-08",
          expires_at: "2026-08-13T10:00:00Z",
        },
      });
    });
    await page.route("**/api/v1/auth/register", async (route) => {
      expect(route.request().postDataJSON()).toMatchObject({
        email,
        purchase_choice_token: purchaseChoiceToken,
      });
      await route.fulfill({
        json: {
          requires_email_verification: true,
          requires_mfa: false,
          email_verification_id: "challenge-1",
          email_verification_email: email,
          email_delivery_status: "sent",
        },
      });
    });
    let confirmationAttempts = 0;
    await page.route("**/api/v1/auth/email-verification/confirm", async (route) => {
      confirmationAttempts += 1;
      const body = route.request().postDataJSON();
      expect(body.challenge_id).toBe("challenge-1");
      if (confirmationAttempts === 1) {
        expect(body.code).toBe("111111");
        await route.fulfill({
          status: 400,
          contentType: "application/problem+json",
          json: {
            status: 400,
            title: "Bad Request",
            detail: "verification code is incorrect",
          },
        });
        return;
      }
      expect(body.code).toBe("654321");
      await route.fulfill({
        json: {
          requires_email_verification: false,
          requires_mfa: false,
          token: "verified-session",
          user,
        },
      });
    });
    await page.route("**/api/v1/workspaces", (route) => route.fulfill({ json: [] }));

    await page.goto("/register?plan=team&billing_period=annual");
    await expect(page.getByText("OpenPost Team")).toBeVisible();
    await expect(page.getByText("$590/year", { exact: true })).toBeVisible();
    await expect(page.getByText("14-day free trial")).toBeVisible();
    await expect(page.getByText("$0 due today. A card is required at checkout.")).toBeVisible();
    await expect(page.getByText("After the trial, $590/year until canceled.")).toBeVisible();
    await page.reload();
    expect(new URL(page.url()).searchParams.get("purchase_choice")).toBe(purchaseChoiceToken);
    await expect(page.getByText("OpenPost Team")).toBeVisible();
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Create account" }).click();

    await expect(page).toHaveURL(/\/verify-email\?/);
    expect(new URL(page.url()).searchParams.get("purchase_choice")).toBe(purchaseChoiceToken);
    await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
    await expect(page.getByText(`Enter the 6-digit code sent to ${email}.`)).toBeVisible();
    await expect(page.getByText("OpenPost Team")).toBeVisible();
    await expect(page.getByRole("button", { name: /Send a new code in/ })).toBeDisabled();

    const verificationCode = page.getByLabel("Verification code");
    const verify = page.getByRole("button", { name: "Verify email" });
    await verificationCode.fill("11111");
    await expect(verify).toBeDisabled();
    await verificationCode.fill("111111");
    await verify.click();
    await expect.poll(() => confirmationAttempts).toBe(1);
    await expect(page.getByText("verification code is incorrect")).toBeVisible();

    await verificationCode.fill("654321");
    await verify.click();
    await expect(page).toHaveURL(/\/onboarding/);
    expect(confirmationAttempts).toBe(2);
  });

  test("text pasted at sign-up becomes the first draft and ticks the first step", async ({
    page,
    request,
  }) => {
    const auth = await registerUser(request, `first-post-${Date.now()}@example.com`);
    await authenticatePage(page, auth.token);
    await page.goto("/onboarding");
    await page.getByLabel("Workspace name").fill("First post E2E");
    await page.getByLabel("Something you already wrote").fill("We shipped offline mode today.");
    await page.getByRole("button", { name: "Create workspace" }).click();

    await expect(page.getByRole("textbox", { name: "Post text" })).toHaveText(
      "We shipped offline mode today.",
    );
    await expect(page).toHaveURL(/\/publications\/[^/]+$/);

    await page.goto("/today");
    const steps = page.getByTestId("first-steps");
    await expect(steps.getByText("Done: Write a post")).toBeAttached();
    await expect(steps.getByRole("link", { name: "Connect an account" })).toBeVisible();
    await expect(page.getByTestId("today-drafts")).toBeVisible();

    await steps.getByRole("button", { name: "Schedule it" }).click();
    await expect(page.getByRole("dialog").getByText("It stays a draft")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);

    await steps.getByRole("button", { name: "Hide" }).click();
    await expect(steps).toBeHidden();
    await page.reload();
    await expect(page.getByTestId("today-line")).toBeVisible();
    await expect(steps).toBeHidden();

    // The steps live on Today alone.
    await page.goto("/publications");
    await expect(page.getByTestId("publication-list")).toContainText("We shipped offline mode");
    await expect(steps).toHaveCount(0);
  });

  test("an empty workspace starts a post from Posts", async ({ page, request }) => {
    const auth = await registerUser(request, `empty-posts-${Date.now()}@example.com`);
    await createWorkspace(request, auth.token, "Empty posts E2E");
    await authenticatePage(page, auth.token);
    await page.goto("/publications");
    await expect(page.getByRole("heading", { name: "Your posts live here" })).toBeVisible();
    await expect(page.getByRole("tab", { name: "Drafts" })).toHaveCount(0);
    await page.getByRole("main").getByRole("button", { name: "New post" }).click();
    await expect(page.getByRole("textbox", { name: "Post text" })).toBeVisible();
  });

  test("protected navigation carries its exact destination through login", async ({
    page,
    request,
  }) => {
    const unique = Date.now().toString(36);
    const email = `auth-deep-link-${unique}@example.com`;
    const auth = await registerUser(request, email);
    await createWorkspace(request, auth.token, "Deep Link E2E");

    await page.goto("/calendar?view=week");
    await expect(page).toHaveURL(/\/login\?redirect=/);
    expect(new URL(page.url()).searchParams.get("redirect")).toBe("/calendar?view=week");
    await submitPassword(page, email);

    await expect(page).toHaveURL(/\/calendar\?view=week$/);

    await page.context().clearCookies();
    await page.goto(`/login?redirect=${encodeURIComponent("https://example.com/steal")}`);
    await expect(page).toHaveURL(/\/login\?redirect=/);
    await submitPassword(page, email);
    await expect(page.getByRole("textbox", { name: "Post text", exact: true })).toBeFocused();
    expect(new URL(page.url()).pathname).toBe("/");
    expect(new URL(page.url()).origin).not.toBe("https://example.com");
  });
});

test.describe("mfa recovery", () => {
  const base32Alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

  function decodeBase32(value: string): Buffer {
    let bits = "";
    for (const character of value.replace(/=+$/u, "").toUpperCase()) {
      const index = base32Alphabet.indexOf(character);
      if (index < 0) throw new Error("Invalid Base32 setup value");
      bits += index.toString(2).padStart(5, "0");
    }

    const bytes: number[] = [];
    for (let offset = 0; offset + 8 <= bits.length; offset += 8) {
      bytes.push(Number.parseInt(bits.slice(offset, offset + 8), 2));
    }
    return Buffer.from(bytes);
  }

  function currentTOTP(secret: string): string {
    const counter = Buffer.alloc(8);
    counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
    const digest = createHmac("sha1", decodeBase32(secret)).update(counter).digest();
    const offset = digest.at(-1)! & 0x0f;
    const value =
      (((digest[offset]! & 0x7f) << 24) |
        ((digest[offset + 1]! & 0xff) << 16) |
        ((digest[offset + 2]! & 0xff) << 8) |
        (digest[offset + 3]! & 0xff)) %
      1_000_000;
    return value.toString().padStart(6, "0");
  }

  async function clearSession(page: Page) {
    await page.waitForLoadState("networkidle");
    await page.context().clearCookies();
  }

  test("recovery codes gate authenticator setup, replace exactly once, and recover sign-in", async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 320, height: 800 });
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    const consoleErrors: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "error" && !message.text().includes("status of 401")) {
        consoleErrors.push(`${page.url()}: ${message.text()}`);
      }
    });

    const unique = Date.now().toString(36);
    const email = `mfa-recovery-${unique}@example.com`;
    const auth = await registerUser(request, email);
    await createWorkspace(request, auth.token, "MFA Recovery E2E");
    await authenticatePage(page, auth.token);
    await page.goto("/settings?tab=security");

    const authenticator = page.getByTestId("authenticator-security-card");
    await authenticator.getByLabel("Current password").fill(password);
    await authenticator.getByRole("button", { name: "Start authenticator setup" }).click();

    const qrCode = authenticator.getByTestId("totp-setup-qr-code");
    await expect(qrCode).toHaveAttribute("src", /^data:image\/png;base64,/u);
    const qrCodeBounds = await qrCode.boundingBox();
    expect((qrCodeBounds?.width ?? 0) >= 220).toBe(true);
    expect((qrCodeBounds?.height ?? 0) >= 220).toBe(true);

    const manualKeyInput = authenticator.getByTestId("totp-manual-entry-key");
    const manualKey = await manualKeyInput.inputValue();
    expect(manualKey.length > 0).toBe(true);
    await authenticator.getByRole("button", { name: "Copy setup key" }).click();
    await expect(authenticator.getByText("Setup key copied.")).toBeVisible();
    const clipboardMatches = await page.evaluate(
      async (expectedValue) => (await navigator.clipboard.readText()) === expectedValue,
      manualKey,
    );
    expect(clipboardMatches).toBe(true);

    const initialCode = currentTOTP(manualKey);
    const rejectedCode = `${initialCode.startsWith("0") ? "1" : "0"}${initialCode.slice(1)}`;
    await authenticator.getByLabel("Enter the 6-digit code from your app").fill(rejectedCode);
    await authenticator.getByRole("button", { name: "Verify authenticator app" }).click();
    await expect(authenticator.getByText("invalid authenticator code")).toBeVisible();
    await expect(qrCode).toBeVisible();
    expect((await manualKeyInput.inputValue()) === manualKey).toBe(true);
    // The deliberately rejected code produces the browser's expected 400 resource log.
    consoleErrors.length = 0;

    await authenticator
      .getByLabel("Enter the 6-digit code from your app")
      .fill(currentTOTP(manualKey));
    await authenticator.getByRole("button", { name: "Verify authenticator app" }).click();

    const recoveryPanel = authenticator.getByTestId("recovery-code-panel");
    await expect(recoveryPanel).toBeVisible();
    await expect(recoveryPanel.getByText("These codes are shown only once.")).toBeVisible();
    const initialCodes = await recoveryPanel.locator("code").allInnerTexts();
    expect(initialCodes).toHaveLength(10);

    const enableAuthenticator = recoveryPanel.getByRole("button", {
      name: "Enable authenticator app",
    });
    await expect(enableAuthenticator).toBeDisabled();
    const download = page.waitForEvent("download");
    await recoveryPanel.getByRole("button", { name: "Download recovery codes" }).click();
    expect((await download).suggestedFilename()).toBe("openpost-recovery-codes.txt");
    await expect(enableAuthenticator).toBeDisabled();

    const savedAcknowledgement = recoveryPanel.getByRole("checkbox", {
      name: "I saved these recovery codes in a safe place.",
    });
    await savedAcknowledgement.focus();
    await page.keyboard.press("Space");
    await expect(savedAcknowledgement).toBeChecked();
    await expect(enableAuthenticator).toBeEnabled();
    await enableAuthenticator.click();
    await expect(recoveryPanel).toHaveCount(0);
    await expect(authenticator.getByText("Authenticator app is enabled.")).toBeVisible();
    const managementPassword = authenticator.getByLabel("Current password");
    const checkRemaining = authenticator.getByRole("button", {
      name: "Check remaining codes",
    });
    await expect(checkRemaining).toBeDisabled();
    await managementPassword.fill(password);
    await checkRemaining.click();
    await expect(authenticator.getByText("10 recovery codes remain.")).toBeVisible();

    await managementPassword.fill(password);
    await authenticator.getByRole("button", { name: "Generate new recovery codes" }).click();
    await expect(recoveryPanel).toContainText("Your existing codes remain valid until you confirm");
    const replacementCodes = await recoveryPanel.locator("code").allInnerTexts();
    expect(replacementCodes).toHaveLength(10);
    expect(replacementCodes).not.toEqual(initialCodes);
    await savedAcknowledgement.check();
    await recoveryPanel.getByRole("button", { name: "Replace recovery codes" }).click();
    await expect(recoveryPanel).toHaveCount(0);

    // Reject a superseded code, then reject a replacement code that has already been used.
    for (const [invalid, valid] of [
      [initialCodes[0], replacementCodes[0]],
      [replacementCodes[0], replacementCodes[1]],
    ] as const) {
      await clearSession(page);
      await page.goto("/login");
      await submitPassword(page, email);
      await expect(page.getByRole("heading", { name: "Verify your identity" })).toBeVisible();
      await page.getByRole("button", { name: "Use a recovery code" }).click();
      const code = page.getByLabel("Recovery code");
      const verify = page.getByRole("button", { name: "Verify recovery code" });
      await code.fill(invalid!);
      await verify.click();
      await expect(page.getByText("That recovery code didn’t work.")).toBeVisible();
      await code.fill(valid!);
      await verify.click();
      await expect(page).toHaveURL(/\/$/u);
    }

    await page.goto("/settings?tab=security");
    const disableAuthenticator = authenticator.getByRole("button", {
      name: "Disable authenticator app",
    });
    await expect(disableAuthenticator).toBeDisabled();
    await authenticator.getByLabel("Current password").fill(password);
    await disableAuthenticator.click();
    const disableDialog = page.getByRole("dialog", {
      name: "Disable the authenticator app?",
    });
    await expect(disableDialog).toBeVisible();
    await disableDialog.getByRole("button", { name: "Disable authenticator app" }).click();
    await expect(
      authenticator.getByRole("button", {
        name: "Start authenticator setup",
      }),
    ).toBeVisible();

    await clearSession(page);
    await page.goto("/login");
    await submitPassword(page, email);
    await expect(page).toHaveURL(/\/$/u);
    await expect(page.getByRole("heading", { name: "Verify your identity" })).toHaveCount(0);
    expect(consoleErrors).toEqual([]);
  });
});

test.describe("organization ownership", () => {
  // Ownership transfer is a destructive, irreversible operation. This test
  // proves the full journey against the real backend: the owner nominates a
  // successor with password reauthentication, the transfer stays pending with
  // the owner still in charge, and the nominee's acceptance flips the roles.
  test("owner nominates a successor and acceptance flips the roles", async ({ page, request }) => {
    const browserErrors: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "error") browserErrors.push(message.text());
    });
    page.on("pageerror", (error) => browserErrors.push(error.message));
    const unique = Date.now().toString(36);
    const auth = await registerUser(request, `ownership-${unique}@example.com`);
    const nomineeEmail = `ownership-nominee-${unique}@example.com`;
    const workspace = await createWorkspace(request, auth.token, "Ownership browser proof");
    const me = await (
      await request.get("/api/v1/auth/me", {
        headers: { Authorization: `Bearer ${auth.token}` },
      })
    ).json();
    const nominee = await addWorkspaceMember(
      request,
      auth.token,
      workspace.id,
      nomineeEmail,
      "viewer",
    );
    const organizationID = workspace.organization_id;
    const removalResponse = await request.delete(
      `/api/v1/workspaces/${workspace.id}/members/${nominee.userID}`,
      { headers: { Authorization: `Bearer ${auth.token}` } },
    );
    expect(removalResponse.ok()).toBeTruthy();
    await page.route(`**/api/v1/organizations/${organizationID}/team`, (route) =>
      route.fulfill({
        contentType: "application/json",
        json: {
          members: [
            { user_id: me.id, email: me.email, role: "owner" },
            { user_id: nominee.userID, email: nomineeEmail, role: "member" },
          ],
          current_seats: 2,
        },
      }),
    );
    await page.route("**/api/v1/auth/security", (route) =>
      route.fulfill({
        contentType: "application/json",
        json: {
          user: { password_usable: true },
          passkeys: [],
          totp_enabled: false,
        },
      }),
    );
    await page.route("**/api/v1/auth/oidc/identities", (route) =>
      route.fulfill({ contentType: "application/json", json: [] }),
    );
    await page.route("**/api/v1/workspaces", (route) =>
      route.fulfill({ contentType: "application/json", json: [] }),
    );
    await page.route("**/api/v1/organizations", (route) =>
      route.fulfill({
        contentType: "application/json",
        json: [
          {
            id: organizationID,
            name: "Ownership browser proof",
            role: "owner",
            created_at: "2026-08-14T12:00:00Z",
          },
        ],
      }),
    );
    await authenticatePage(page, auth.token);
    await page.goto(`/settings?tab=ownership&organization=${organizationID}`);
    await expect(page.getByRole("button", { name: "Nominate successor" })).toBeVisible();
    await page.getByLabel("Successor").click();
    await page.getByRole("option", { name: new RegExp(nomineeEmail) }).click();
    await page
      .getByLabel("Type Ownership browser proof to confirm")
      .fill("Ownership browser proof");
    await page.getByLabel("Current password").fill(password);
    const passwordReauth = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === "/api/v1/auth/reauth/password",
    );
    const ownershipInitiation = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/api/v1/organizations/${organizationID}/ownership-transfer`,
    );
    await page.getByRole("button", { name: "Nominate successor" }).click();
    expect((await passwordReauth).ok()).toBeTruthy();
    expect((await ownershipInitiation).ok()).toBeTruthy();
    await expect(page.getByText("Ownership transfer pending")).toBeVisible();
    await expect(page.getByText(/You remain owner until acceptance/)).toBeVisible();
    expect(browserErrors).toEqual([]);

    const transferResponse = await request.get(
      `/api/v1/organizations/${organizationID}/ownership-transfer`,
      { headers: { Authorization: `Bearer ${auth.token}` } },
    );
    expect(transferResponse.ok()).toBeTruthy();
    const ownershipState = await transferResponse.json();
    expect(ownershipState.pending).toBe(true);
    const transfer = ownershipState.transfer;

    await authenticatePage(page, nominee.token);
    await page.goto(`/ownership-transfer?id=${transfer.id}`);
    await expect(page.getByText(/nominated you to become the only owner/)).toBeVisible();
    await page.getByRole("button", { name: "Accept ownership" }).click();
    await expect(page.getByText(/prior owner is now an administrator/)).toBeVisible();
    const acceptedTeamResponse = await request.get(`/api/v1/organizations/${organizationID}/team`, {
      headers: { Authorization: `Bearer ${nominee.token}` },
    });
    expect(acceptedTeamResponse.ok()).toBeTruthy();
    const acceptedTeam = await acceptedTeamResponse.json();
    expect(acceptedTeam.members).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ user_id: nominee.userID, role: "owner" }),
        expect.objectContaining({ user_id: me.id, role: "admin" }),
      ]),
    );
    expect(browserErrors).toEqual([]);
  });
});

test.describe("destructive operations", () => {
  // The create/switch selection races behind the 2026-09-03 skip were fixed by
  // decoupling workspace selection from dialog mount state
  // (create-workspace-dialog.svelte) and by taking the refresh-only path for
  // stale implicit bootstraps (workspace.svelte.ts). Re-enabled to prove the
  // delete-active-workspace selection handoff end to end.
  test("workspace settings delete the active workspace and keep another", async ({
    page,
    request,
  }) => {
    const unique = Date.now().toString(36);
    const auth = await registerUser(request, `workspace-delete-${unique}@example.com`);
    const doomed = await createWorkspace(request, auth.token, "Doomed Workspace");
    const keeperResponse = await request.post("/api/v1/workspaces", {
      headers: { Authorization: `Bearer ${auth.token}` },
      data: { name: "Keeper Workspace", organization_id: doomed.organization_id },
    });
    expect(keeperResponse.ok()).toBeTruthy();
    const keeper = await keeperResponse.json();
    await authenticatePage(page, auth.token);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/settings?tab=general&workspace=${doomed.id}`);

    const renameResponse = await request.patch(`/api/v1/workspaces/${doomed.id}/settings`, {
      headers: { Authorization: `Bearer ${auth.token}` },
      data: { name: "Canonical Workspace" },
    });
    expect(renameResponse.ok()).toBeTruthy();

    await page.getByRole("button", { name: "Delete workspace" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: "Delete this workspace?" })).toBeVisible();
    await expect(dialog.getByText("Removed permanently")).toBeVisible();
    await expect(dialog.getByText("Retained records")).toBeVisible();
    await expect(
      dialog.getByText("This workspace cannot be recovered after deletion."),
    ).toBeVisible();
    await page.setViewportSize({ width: 320, height: 760 });
    await expect(dialog).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 800 });
    await dialog.getByLabel("Enter Canonical Workspace exactly").fill("Canonical Workspace");
    await dialog.getByLabel("Current password").fill("wrong-password");
    await dialog.getByRole("button", { name: "Delete workspace" }).click();
    // A rejected password says so; the server's detail stays internal.
    await expect(dialog.getByText("That password didn’t match. Try again.")).toBeVisible();
    await expect(dialog.getByLabel("Enter Canonical Workspace exactly")).toHaveValue(
      "Canonical Workspace",
    );
    await expect(dialog).toBeVisible();
    expect(new URL(page.url()).searchParams.get("workspace")).toBe(doomed.id);

    async function workspaceIDs() {
      const response = await request.get("/api/v1/workspaces", {
        headers: { Authorization: `Bearer ${auth.token}` },
      });
      expect(response.ok()).toBeTruthy();
      return (await response.json()).map((workspace: { id: string }) => workspace.id);
    }
    expect(await workspaceIDs()).toContain(doomed.id);

    await dialog.getByLabel("Current password").fill(password);
    await dialog.getByRole("button", { name: "Delete workspace" }).click();

    await expect(page).toHaveURL(/\/$/);

    const remaining = await workspaceIDs();
    expect(remaining).toContain(keeper.id);
    expect(remaining).not.toContain(doomed.id);
  });
});

test("private signup removes the invitation before the first auth request and keeps plan selection", async ({
  page,
  baseURL,
}) => {
  // Exercise the real Secure cookie on an HTTPS origin backed only by the local app.
  const origin = "https://hosted.openpost.test";
  await page.route(`${origin}/**`, async (route) => {
    const { pathname, search } = new URL(route.request().url());
    const response = await route.fetch({ url: `${baseURL}${pathname}${search}` });
    await route.fulfill({ response });
  });
  const code = "c".repeat(64);
  const configuration = page.waitForRequest(`${origin}/api/v1/auth/config`);
  await page.goto(`${origin}/register?plan=founder&billing_period=monthly#signup=${code}`);
  const request = await configuration;
  expect(await request.headerValue("cookie")).toContain(`__Secure-openpost_signup=${code}`);
  await expect(page).toHaveURL(`${origin}/register?plan=founder&billing_period=monthly`);
  const other = await page.context().cookies(`${origin}/api/v1/billing/purchase-choice`);
  expect(other.some((cookie) => cookie.name === "__Secure-openpost_signup")).toBe(false);
});
