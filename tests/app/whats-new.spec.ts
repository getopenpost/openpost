import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { authenticatePage, createWorkspace, registerUser } from "./helpers";

test.use({ serviceWorkers: "block" });

test("release highlights follow the installed version and can be reopened after dismissal", async ({
  page,
  request,
}) => {
  const versions = Array.from(
    readFileSync(new URL("../../CHANGELOG.md", import.meta.url), "utf8").matchAll(
      /^## \[(\d+\.\d+\.\d+)\]/gm,
    ),
    (match) => match[1],
  );
  const auth = await registerUser(request, `alex-${randomUUID().slice(0, 5)}@example.com`);
  await createWorkspace(request, auth.token, "Studio North");
  await authenticatePage(page, auth.token);
  // Simulate installing two successive binaries with the same account and browser.
  let version = versions[1];
  await page.route(
    (url) => url.pathname === "/publications",
    async (route) => {
      const response = await route.fetch();
      const body = (await response.text()).replace(
        /<meta name="openpost-version" content="[^"]*">/,
        `<meta name="openpost-version" content="v${version}">`,
      );
      await route.fulfill({ response, body });
    },
  );
  await page.goto("/publications");
  const notice = page.getByRole("button", { name: /What’s new/ });
  await expect(notice).toContainText(version);
  await page.getByRole("button", { name: "Dismiss update" }).click();
  await page.reload();
  await expect(page.getByTestId("profile-menu-trigger")).toBeVisible();
  await expect(notice).toHaveCount(0);

  version = versions[0];
  await page.reload();
  await expect(notice).toContainText(version);
  await notice.click();
  const dialog = page.getByRole("dialog", { name: "What’s new" });
  await expect(dialog).toContainText(version);
  await expect(dialog.getByRole("listitem").first()).toBeVisible();
  await page.setViewportSize({ width: 320, height: 585 });
  const changelog = dialog.getByRole("link");
  await expect(changelog).toBeInViewport();
  await expect(changelog).toHaveAttribute("href", `https://openpo.st/changelog#v${version}`);
  await page.setViewportSize({ width: 1220, height: 820 });
  await dialog.getByRole("button", { name: "Previous release" }).click();
  await expect(dialog).toContainText(versions[1]);
  await expect(changelog).toHaveAttribute("href", `https://openpo.st/changelog#v${versions[1]}`);
  await page.keyboard.press("Escape");
  await expect(notice).toHaveCount(0);
  await page.getByTestId("profile-menu-trigger").click();
  await page.getByRole("menuitem", { name: "What’s new" }).click();
  await expect(dialog).toContainText(version);
  version = versions[1];
  await page.reload();
  await expect(page.getByTestId("profile-menu-trigger")).toBeVisible();
  await expect(notice).toHaveCount(0);

  version = "99.0.0";
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(notice).toContainText(version);
  await notice.click();
  await expect(dialog).toContainText(version);
  await page.setViewportSize({ width: 320, height: 585 });
  await expect(changelog).toHaveAttribute("href", `https://openpo.st/changelog#v${version}`);
  await expect(changelog).toBeInViewport({ ratio: 1 });
  await expect(dialog.getByRole("button", { name: "Next release" })).toBeInViewport({ ratio: 1 });
  await dialog.getByRole("button", { name: "Previous release" }).click();
  await expect(dialog).toContainText(versions[0]);
});
