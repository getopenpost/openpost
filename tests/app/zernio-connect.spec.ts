import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { addWorkspaceMember, authenticatePage, createWorkspace, registerUser } from "./helpers";

test.use({ serviceWorkers: "block" });

test("a member connects Instagram through Zernio and sees only the confirmed account", async ({
  page,
  request,
  baseURL,
}) => {
  const owner = await registerUser(request, `owner-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, owner.token, "Studio");
  const member = await addWorkspaceMember(
    request,
    owner.token,
    workspace.id,
    `member-${randomUUID()}@example.com`,
    "approver",
  );
  await authenticatePage(page, member.token);

  const state = randomUUID();
  const authURL = "https://zernio.com/connect/welcome?ticket=local";
  const accountsURL = new URL("/accounts", baseURL);
  const account = {
    id: randomUUID(),
    workspace_id: workspace.id,
    platform: "instagram",
    account_username: "confirmed_studio",
    publishing_backend: "zernio",
    capability_checked_at: new Date().toISOString(),
    is_active: true,
  };
  await page.context().route(
    (url) => url.origin !== accountsURL.origin,
    (route) => route.abort(),
  );
  await page.route(authURL, (route) =>
    route.fulfill({ contentType: "text/html", body: "<title>Mock sign-in</title>" }),
  );
  await page.route("**/api/v1/accounts/providers?**", (route) =>
    route.fulfill({
      json: [
        {
          platform: "instagram",
          auth_mode: "oauth",
          status: "needs_configuration",
          configured: false,
          readiness: { state: "needs_configuration", connectable: false },
          zernio_available: true,
        },
      ],
    }),
  );
  let confirmed = false;
  await page.route("**/api/v1/accounts?**", (route) =>
    route.fulfill({ json: confirmed ? [account] : [] }),
  );
  const calls: unknown[] = [];
  const confirm = Promise.withResolvers<void>();
  await page.route(/\/api\/v1\/accounts\/zernio\b/, async (route) => {
    const req = route.request();
    const path = req.url().slice(accountsURL.origin.length);
    calls.push([req.method(), path, req.postDataJSON()]);
    if (path === "/api/v1/accounts/zernio/connect") {
      await route.fulfill({ json: { auth_url: authURL } });
    } else if (path === "/api/v1/accounts/zernio/complete") {
      expect(page.url()).toBe(accountsURL.href);
      await confirm.promise;
      confirmed = true;
      await route.fulfill({ json: { workspace_id: workspace.id, account_ids: [account.id] } });
    } else {
      await route.abort();
    }
  });

  await page.goto("/accounts");
  const instagram = page.getByTestId("provider-card-instagram");
  await expect(instagram).toBeVisible();
  await expect(page.getByRole("button", { name: /Set up Zernio|Manage Zernio/ })).toHaveCount(0);
  await instagram.getByRole("button", { name: "Connect", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel("Zernio API key")).toHaveCount(0);
  await dialog.getByRole("button", { name: /Continue with Zernio/ }).click();
  await expect(page).toHaveURL(authURL);
  await page.goto(
    `/accounts?zernio_state=${state}&connected=instagram&accountId=spoofed&account_id=spoofed&workspace_id=other&username=spoofed#profile`,
  );

  // Let the initial empty list render before the server confirms the account.
  await expect(page).toHaveURL(accountsURL.href);
  await expect(instagram).toBeVisible();
  await expect.poll(() => calls).toHaveLength(2);
  await expect(page.getByText(/spoofed|confirmed_studio/)).toHaveCount(0);
  confirm.resolve();

  await expect(page.getByTestId(`account-card-${account.id}`)).toContainText("confirmed_studio");
  await expect(page.getByText("Account connected through Zernio.")).toBeVisible();
  await expect(page.getByText(/spoofed/)).toHaveCount(0);
  await expect(page).toHaveURL(accountsURL.href);
  expect(calls).toEqual([
    [
      "POST",
      "/api/v1/accounts/zernio/connect",
      { workspace_id: workspace.id, platform: "instagram" },
    ],
    ["POST", "/api/v1/accounts/zernio/complete", { state }],
  ]);
});
