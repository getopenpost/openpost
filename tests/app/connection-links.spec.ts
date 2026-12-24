import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { openClientLinks } from "./connection-link-fixture";

test.use({ viewport: { width: 320, height: 720 }, serviceWorkers: "block" });

test("a workspace editor can copy and revoke a restricted link", async ({ page, request }) => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  const { open, dialog, linkToken } = await openClientLinks(page, request);
  await open.click();
  const create = dialog.getByRole("button", { name: "Create link" });
  await expect(create).toBeDisabled();
  await expect(dialog.getByText(/Telegram|WhatsApp/)).toHaveCount(0);
  for (const name of ["Instagram", "Pinterest", "1 day"])
    await dialog.getByRole("button", { name, exact: true }).click();
  await create.click();
  await dialog.getByRole("button", { name: "Copy link" }).click();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe(new URL(page.url()).origin + "/connect#link=" + linkToken);
  await dialog.getByRole("button", { name: "Done" }).click();
  await open.click();
  await dialog.getByRole("button", { name: "Revoke link" }).click();
  await expect(dialog.getByText("Revoked", { exact: true })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Revoke link" })).toHaveCount(0);
});

test("a guest reviews the exact accounts in the original tab before granting access", async ({
  page,
}) => {
  const token = "e".repeat(64);
  let state: string = "";
  const confirmation = "d".repeat(64);
  const workspace_name = "Studio";
  let browser = "";
  let confirmations = 0;
  const urls: string[] = [];
  page.on("request", (request) => urls.push(request.url()));
  await page.route("https://sign-in.example/approve", (route) =>
    route.fulfill({
      status: 302,
      headers: { Location: new URL("/connect?zernio_state=" + state, page.url()).href },
    }),
  );
  await page.route("**/api/v1/connection-links/*", async (route) => {
    const req = route.request();
    const body = req.postDataJSON();
    expect(req.method()).toBe("POST");
    expect(await req.headerValue("cookie")).toBeNull();
    switch (new URL(req.url()).pathname.split("/").pop()) {
      case "preview":
        expect(body).toEqual({ token });
        return route.fulfill({
          json: {
            workspace_name,
            platforms: ["instagram"],
            expires_at: new Date(Date.now() + 86400000).toISOString(),
          },
        });
      case "start":
        expect(body).toEqual({ token, platform: "instagram", browser: expect.any(String) });
        browser = body.browser;
        return route.fulfill({
          json: { auth_url: "https://sign-in.example/approve" },
        });
      case "review":
        expect(body).toEqual({ browser, state });
        return route.fulfill({
          json: {
            workspace_name,
            platform: "instagram",
            accounts: ["studio_sample"],
            confirmation,
          },
        });
      case "confirm":
        expect(body).toEqual({ browser, state, confirmation });
        confirmations++;
        return route.fulfill({ status: 204 });
      default:
        throw new Error("Unexpected operation");
    }
  });
  async function review() {
    state = randomUUID();
    await page.goto("/connect#link=" + token);
    await expect(page.getByRole("heading", { name: "Connect to Studio" })).toBeVisible();
    await expect(page).toHaveURL(/\/connect$/);
    await page.getByRole("button", { name: "Instagram" }).click();
    await expect(page.getByText("studio_sample")).toBeVisible();
    await expect(page).toHaveURL(/\/connect$/);
  }
  await review();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("heading", { name: "No accounts were shared" })).toBeVisible();
  await page.goto("/connect?zernio_state=" + state);
  await expect(page.getByText(/no longer available/)).toBeVisible();
  await review();
  expect(confirmations).toBe(0);
  await page.getByRole("button", { name: "Share access" }).click();
  await expect(page.getByRole("heading", { name: /Connection complete/ })).toBeVisible();
  expect(confirmations).toBe(1);
  expect(urls.join(" ")).not.toContain(token);
  await page.goto("/connect?zernio_state=" + state);
  await expect(page.getByText(/no longer available/)).toBeVisible();
});
