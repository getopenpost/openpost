import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { authenticatePage, createPublication, createWorkspace, registerUser } from "./helpers";

test("a few remembered words open the note they came from, on a computer and a phone", async ({
  page,
  request,
}) => {
  const { token } = await registerUser(request, `search-${randomUUID()}@example.com`);
  const headers = { Authorization: `Bearer ${token}` };
  const workspace = await createWorkspace(request, token, "Search");
  const elsewhere = await createWorkspace(request, token, "Elsewhere");
  await createPublication(request, token, workspace.id, "Slow café mornings and warm cups");
  await createPublication(request, token, elsewhere.id, "A café in the other workspace");
  const note = await request.post("/api/v1/scratchpad", {
    headers,
    data: { workspace_id: workspace.id, text: "Ask the café for their opening day" },
  });
  expect(note.ok(), await note.text()).toBe(true);
  await authenticatePage(page, token);
  await page.addInitScript(
    (current) => localStorage.setItem("openpost_current_workspace", JSON.stringify(current)),
    workspace,
  );
  await page.goto("/today");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

  // No accent and half a word are enough.
  await page.keyboard.press("ControlOrMeta+k");
  const input = page.getByTestId("command-palette-input");
  await input.fill("caf");
  await expect(page.getByRole("option", { name: /Slow café mornings/ })).toBeVisible();
  await expect(page.getByRole("option", { name: /Ask the café/ })).toBeVisible();
  await expect(page.getByRole("option", { name: /other workspace/ })).toHaveCount(0);

  await page.getByRole("option", { name: "See all results for “caf”" }).click();
  await expect(page).toHaveURL(/\/search\?q=caf/);
  await expect(page.getByTestId("search-summary")).toHaveText("2 results for “caf”");
  await page.getByRole("button", { name: /^Notes/ }).click();
  await expect(page).toHaveURL(/kind=note/);
  await expect(page.locator("[data-finding]")).toHaveCount(1);
  await page.getByRole("searchbox").focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/ideate#scratch-/);
  await page.goBack();
  await expect(page.getByRole("searchbox")).toHaveValue("caf");

  // A phone has the search beside the bell, and offers what was opened before.
  await page.setViewportSize({ width: 390, height: 780 });
  await page.getByTestId("mobile-search").click();
  await expect(input).toBeFocused();
  await expect(page.getByRole("option", { name: /Ask the café/ })).toBeVisible();
  await input.fill("zzzzq");
  await expect(page.getByTestId("command-palette-note")).toHaveText("Nothing matches “zzzzq”");
});
