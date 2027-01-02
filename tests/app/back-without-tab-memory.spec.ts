import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { authenticatePage, createWorkspace, registerUser } from "./helpers";

test("Back keeps working in a tab the browser brought back without its memory", async ({
  page,
  request,
}) => {
  const { token } = await registerUser(request, `tab-memory-${randomUUID()}@example.com`);
  await createWorkspace(request, token, "Tab memory");
  await authenticatePage(page, token);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto("/media");
  const heading = (name: string) => page.getByRole("heading", { level: 1, name, exact: true });
  await expect(heading("Media")).toBeVisible();
  for (const name of ["Posts", "Analytics", "Inbox"]) {
    await page.getByRole("link", { name, exact: true }).first().click();
    await expect(heading(name)).toBeVisible();
  }

  // A phone that closed the tab to free memory reopens it with its history and nothing else.
  await page.addInitScript(() => sessionStorage.clear());
  await page.reload();
  await expect(heading("Inbox")).toBeVisible();

  for (const name of ["Analytics", "Posts", "Media"]) {
    await page.goBack();
    await expect(heading(name)).toBeVisible();
  }
  expect(errors).toEqual([]);
});
