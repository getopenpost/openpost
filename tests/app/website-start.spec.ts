import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { authenticatePage, registerUser } from "./helpers";

// The server's reading is covered by its own tests. This is what it streams for a small site.
const harbourlog = readFileSync(
  new URL("./fixtures/website-start.ndjson", import.meta.url),
  "utf8",
);

test("a website at sign-up becomes a brand, a voice and drafts only once it looks right", async ({
  page,
  request,
}) => {
  const auth = await registerUser(request, `website-start-${randomUUID()}@example.com`);
  await authenticatePage(page, auth.token);
  await page.route("**/api/v1/website-start/read", (route) =>
    route.fulfill({ contentType: "application/x-ndjson", body: harbourlog }),
  );
  await page.goto("/onboarding");
  await page.getByLabel("Workspace name").fill("Harbourlog");
  await page.getByLabel("Your website").fill("harbourlog.app");
  await page.getByRole("button", { name: "Create workspace" }).click();

  await expect(page.getByRole("heading", { name: "Does this look like you?" })).toBeVisible();
  await expect(page.getByRole("img", { name: "Logo" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "How you write" })).toHaveValue(
    "Plain and warm. Short sentences. No emoji.",
  );
  await expect(page.getByText("harbourlog.app/notes/weather: “The weather")).toBeVisible();
  await page.getByRole("button", { name: "Remove color: Buoy" }).click();
  await page.getByRole("textbox", { name: "One detail" }).fill("The weather writes itself.");
  await page.getByRole("button", { name: "Remove this post: A question" }).click();
  await expect(page.getByText("“A question” removed")).toBeVisible();

  // Reloading right after a change keeps it.
  await page.reload();
  await expect(page.getByRole("textbox", { name: "One detail" })).toHaveValue(
    "The weather writes itself.",
  );
  await page.goto("/publications");
  await expect(page.getByText("The weather writes itself.")).toHaveCount(0);
  await page.goBack();

  await page.getByRole("button", { name: "Looks right" }).click();
  // A new workspace opens where its first steps are.
  await expect(page).toHaveURL(/\/today$/);
  await expect(page.getByTestId("first-steps").getByText("Done: Write a post")).toBeAttached();
  await page.goto("/publications?tab=drafts");
  const drafts = page.getByTestId("publication-list");
  await expect(drafts).toContainText("The weather writes itself.");
  await expect(drafts).toContainText("I lost a whole summer of sailing notes");
  await expect(drafts).not.toContainText("If you could keep one line");

  await page.goto("/settings?tab=brand");
  await expect(page.getByLabel("Color name").first()).toHaveValue("Deep tide");
  await expect(page.locator('input[value="Buoy"]')).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Read from your website" })).toBeVisible();
});

test("a proxy origin mismatch keeps the workspace name for a retry", async ({ page, request }) => {
  const auth = await registerUser(request, `proxy-onboarding-${randomUUID()}@example.com`);
  await authenticatePage(page, auth.token);
  await page.goto("/onboarding");
  const name = page.getByLabel("Workspace name");
  await name.fill("Northwind Studio");
  const submit = page.getByRole("button", { name: "Create workspace" });
  let mismatched = true;
  await page.route("**/api/v1/workspaces", async (route) => {
    if (!mismatched) return route.continue();
    mismatched = false;
    const response = await route.fetch({ headers: { Origin: "https://post.example.org" } });
    expect(response.status()).toBe(403);
    await route.fulfill({ response });
  });
  await submit.click();
  await expect(page.getByText(/reverse proxy/i)).toBeVisible();
  await expect(name).toHaveValue("Northwind Studio");
  await submit.click();
  await expect(page).toHaveURL(/\/today$/);
});
