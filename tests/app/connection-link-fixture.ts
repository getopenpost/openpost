import { randomUUID } from "node:crypto";
import { expect, type APIRequestContext, type Page } from "@playwright/test";
import { authenticatePage, createWorkspace, registerUser } from "./helpers";

export async function openClientLinks(page: Page, request: APIRequestContext) {
  const { token } = await registerUser(request, `studio-${randomUUID()}@studio.example`);
  const workspace = await createWorkspace(request, token, "Studio");
  await authenticatePage(page, token);
  const id = randomUUID();
  const linkToken = "e".repeat(64);
  const platforms = ["instagram", "pinterest"];
  const expires_at = new Date(Date.now() + 86400000).toISOString();
  let status = "";
  await page.route("**/api/v1/accounts/providers?**", (route) =>
    route.fulfill({
      json: [...platforms, "telegram", "whatsapp"].map((platform) => ({
        platform,
        auth_mode: "zernio",
        status: "available",
        configured: true,
        readiness: { state: "healthy", connectable: true },
        zernio_available: true,
        zernio_managed: true,
      })),
    }),
  );
  await page.route("**/api/v1/connection-links**", async (route) => {
    const req = route.request();
    if (req.method() === "GET") {
      expect(new URL(req.url()).searchParams.get("workspace_id")).toBe(workspace.id);
      return route.fulfill({ json: status ? [{ id, status, expires_at, platforms }] : [] });
    }
    if (req.url().endsWith("/revoke")) {
      expect(req.postDataJSON()).toEqual({ workspace_id: workspace.id, id });
      status = "revoked";
      return route.fulfill({ status: 204 });
    }
    expect(req.postDataJSON()).toEqual({ workspace_id: workspace.id, platforms, days: 1 });
    status = "open";
    return route.fulfill({ json: { id, token: linkToken } });
  });
  await page.goto("/accounts");
  const open = page.getByRole("button", { name: "Client connection links" });
  await expect(open).toBeVisible();
  await open.scrollIntoViewIfNeeded();
  const dialog = page.getByRole("dialog", { name: "Client connection links" });
  return { open, dialog, linkToken };
}
