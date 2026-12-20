import { randomUUID } from "node:crypto";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { authenticatePage, createWorkspace, registerUser } from "./helpers";

const workspaceName = "InternationalDocumentaryPhotographyCollective · استوديو بيروت · 東京 📷";
const inviter = "نور الهدى عبد الرحمن 👩🏽‍💻";
const invitee =
  "aleksandra.wisniewskakowalczyk+editorial@internationalphotographycollective.example.com";

async function checkLayout(page: Page, screen: string, ...targets: [Locator, ...Locator[]]) {
  await expect(targets[0]).toBeVisible();
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  expect
    .soft(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), screen)
    .toBeLessThanOrEqual(0);
  for (const target of targets) {
    await expect(target).toBeVisible();
    const overflow = await target.evaluate((el) => {
      const { left, right } = el.getBoundingClientRect();
      return Math.max(-left, right - innerWidth, el.scrollWidth - el.clientWidth);
    });
    expect.soft(overflow, `${screen}: ${target} clips its content`).toBeLessThanOrEqual(1);
    await target.scrollIntoViewIfNeeded();
    await expect.soft(target).toBeInViewport({ ratio: 1 });
  }
}

for (const [size, width, height, colorScheme] of [
  ["desktop", 1360, 900, "light"],
  ["compact", 320, 740, "dark"],
] as const) {
  test.describe(`Account details at ${size} width`, () => {
    test.use({
      viewport: { width, height },
      colorScheme,
      contextOptions: { reducedMotion: "reduce", serviceWorkers: "block" },
    });

    test("long identities fit the invitation and security settings", async ({ page, request }) => {
      const owner = `internationaldocumentaryphotography+studio${randomUUID().slice(0, 8)}@editorialcollective.example.com`;
      const { token } = await registerUser(request, owner);
      const headers = { Authorization: `Bearer ${token}` };
      await expect(
        await request.patch("/api/v1/auth/profile", {
          headers,
          data: { display_name: inviter },
        }),
      ).toBeOK();
      const workspace = await createWorkspace(request, token, workspaceName);
      const invitation = await request.post(`/api/v1/workspaces/${workspace.id}/invitations`, {
        headers,
        data: { email: invitee, role: "editor" },
      });
      await expect(invitation).toBeOK();
      const url = new URL((await invitation.json()).accept_url);
      const invitePath = url.pathname + url.search + url.hash;
      await page.goto(invitePath);
      await checkLayout(
        page,
        `invite-${size}`,
        page.getByRole("heading", { name: workspaceName }),
        page.locator("dd").filter({ hasText: inviter }),
        page.locator("dd").filter({ hasText: invitee }),
        page.getByRole("link", { name: "Create account" }),
        page.getByRole("link", { name: "Sign in" }),
      );

      await authenticatePage(page, token);
      await page.goto("/settings?tab=security");
      const nav = page.getByTestId("settings-navigation");
      const active =
        size === "compact"
          ? nav.getByLabel("Settings", { exact: true })
          : nav.getByRole("link", { name: "Security" });
      await expect(active).toHaveText("Security");
      const email = page.getByTestId("email-change-card");
      await checkLayout(
        page,
        `security-${size}`,
        email.getByText(owner, { exact: true }),
        email.getByRole("button", { name: "Edit Sign-in email" }),
        active,
        page.getByRole("button", { name: "Start authenticator setup" }),
        page.getByRole("button", { name: "Add passkey" }),
      );

      if (size === "compact") {
        await page.goto(invitePath);
        const switchAccount = page.getByRole("button", { name: "Use another account" });
        await page.evaluate(() => {
          document.documentElement.style.fontSize = "200%";
        });
        await checkLayout(page, "invite-mismatch-200%", switchAccount);
        await switchAccount.click();
        await expect(page).toHaveURL(
          (url) => url.pathname === "/login" && url.searchParams.get("redirect") === invitePath,
        );
        await expect(page.getByLabel("Email", { exact: true })).toBeVisible();
      }
    });

    test("verification keeps the recipient and sign-in link readable", async ({ page }) => {
      const query = new URLSearchParams({ challenge: randomUUID(), email: invitee });
      await page.goto(`/verify-email?${query}`);
      await expect(page.getByLabel("Verification code")).toBeVisible();
      await expect(page.getByText("Confirming your plan choice…")).toBeHidden();
      await checkLayout(
        page,
        `verify-${size}`,
        page.getByText(invitee),
        page.getByLabel("Verification code"),
        page.getByRole("button", { name: "Verify email" }),
        page.getByRole("button", { name: "Send a new code" }),
        page.getByRole("link", { name: "Back to sign in" }),
      );
    });
  });
}
