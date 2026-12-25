import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { execute } from "./database";
import { authenticatePage, createWorkspace, registerUser } from "./helpers";

// Withheld answers must reach the routes below, not a service worker.
test.use({ serviceWorkers: "block", viewport: { width: 1440, height: 900 } });

const editor = (page: Page) => page.getByRole("textbox", { name: "Post text", exact: true });
const destination = (page: Page, name: string) => page.getByRole("button", { name });
const kept = (page: Page) => page.evaluate(() => localStorage.getItem("openpost-start-answers"));

async function openedOnce(page: Page, request: APIRequestContext) {
  const { token } = await registerUser(request, `remembered-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, token, "Remembered");
  const headers = { Authorization: `Bearer ${token}` };
  const account = (platform: string, name: string) => {
    const id = randomUUID();
    execute(
      `INSERT INTO social_accounts (id,workspace_id,slug,platform,account_id,account_username,access_token_encrypted,is_active) VALUES ('${id}','${workspace.id}','kept-${id}','${platform}','${id}','${name}','\\x00',true);`,
    );
    return id;
  };
  const socialSet = async (name: string, accountId: string) => {
    const response = await request.post("/api/v1/social-sets", {
      headers,
      data: {
        workspace_id: workspace.id,
        name,
        accounts: [{ social_account_id: accountId }],
        is_default: true,
      },
    });
    expect(response.ok(), await response.text()).toBe(true);
  };
  await socialSet("Everyday", account("bluesky", "founder-sky"));
  await authenticatePage(page, token);
  await page.goto("/");
  await expect(destination(page, "Everyday")).toBeVisible();
  await page.waitForLoadState("networkidle");
  return { account, socialSet };
}

/** Holds every answer of the server until the returned function is called. */
async function holdAnswers(page: Page) {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/v1/**", async (route) => {
    await held;
    await route.continue();
  });
  return release;
}

test("a reload opens the composer before the server answers", async ({ page, request }) => {
  await openedOnce(page, request);
  const release = await holdAnswers(page);

  await page.reload({ waitUntil: "commit" });
  await expect(editor(page)).toBeFocused();
  await expect(destination(page, "Everyday")).toBeVisible();
  await expect(page.getByRole("tab", { name: /founder-sky/ })).toBeVisible();
  await page.keyboard.type("Shipped today.");

  release();
  await page.waitForLoadState("networkidle");
  await expect(editor(page)).toHaveText("Shipped today.");
  await expect(destination(page, "Everyday")).toBeVisible();
});

test("the server's accounts and sets replace the remembered ones", async ({ page, request }) => {
  const { account, socialSet } = await openedOnce(page, request);
  await socialSet("Launch week", account("mastodon", "founder-toots"));
  const release = await holdAnswers(page);

  await page.reload({ waitUntil: "commit" });
  await expect(destination(page, "Everyday")).toBeVisible();

  release();
  await expect(destination(page, "Launch week")).toBeVisible();
  await expect(page.getByRole("tab", { name: /founder-toots/ })).toBeVisible();
  await expect(page.getByRole("tab", { name: /founder-sky/ })).toHaveCount(0);
});

test("a session that ended elsewhere shows sign-in and leaves nothing behind", async ({
  page,
  request,
}) => {
  await openedOnce(page, request);
  await page.context().clearCookies();

  await page.reload();
  await expect(page.getByRole("link", { name: "Sign in" })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(editor(page)).toHaveCount(0);
  expect(await kept(page)).toBeNull();
});

test("a new version waits for the server, and signing out forgets everything", async ({
  page,
  request,
}) => {
  await openedOnce(page, request);
  await page.goto("/calendar");
  const answers = JSON.parse((await kept(page)) ?? "null");
  expect(answers.version).toBeTruthy();

  // Another build may expect another shape.
  await page.addInitScript(
    (older) => {
      if (sessionStorage.getItem("seeded")) return;
      sessionStorage.setItem("seeded", "yes");
      localStorage.setItem("openpost-start-answers", older);
    },
    JSON.stringify({ ...answers, version: "older" }),
  );
  const release = await holdAnswers(page);
  await page.goto("/", { waitUntil: "commit" });
  await expect.poll(() => kept(page)).toBeNull();
  await expect(page.locator("#openpost-start-writing")).toBeFocused();
  await expect(editor(page)).toHaveCount(0);
  release();
  await expect(destination(page, "Everyday")).toBeVisible();

  await page.goto("/calendar");
  expect(JSON.parse((await kept(page)) ?? "null").version).toBe(answers.version);
  await page.getByRole("button", { name: /remembered-.*@example\.com/ }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  expect(await kept(page)).toBeNull();
});
