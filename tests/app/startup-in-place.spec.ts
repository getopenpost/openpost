import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { execute } from "./database";
import { authenticatePage, createWorkspace, registerUser } from "./helpers";

// Withheld downloads and answers must reach the routes below, not a service worker.
test.use({ serviceWorkers: "block", viewport: { width: 1440, height: 900 } });

const startField = (page: Page) => page.locator("#openpost-start-writing");
const editor = (page: Page) => page.getByRole("textbox", { name: "Post text", exact: true });

/** Where the first line of a text box starts, without its padding. */
const textStart = (page: Page, selector: string) =>
  page.locator(selector).evaluate((node) => {
    const line = node.querySelector("p") ?? node;
    const { x, y } = line.getBoundingClientRect();
    const { paddingLeft, paddingTop } = getComputedStyle(line);
    return {
      x: Math.round(x + parseFloat(paddingLeft)),
      y: Math.round(y + parseFloat(paddingTop)),
    };
  });

const inlineEnd = (page: Page, selector: string) =>
  page.locator(selector).evaluate((node) => Math.round(node.getBoundingClientRect().right));

test("a reload holds the page still while the composer loads", async ({ page, request }) => {
  const auth = await registerUser(request, `start-in-place-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, auth.token, "Steady page");
  const [inSet, outside] = ["x", "bluesky"].map((platform) => ({ id: randomUUID(), platform }));
  for (const { id, platform } of [inSet, outside])
    execute(
      `INSERT INTO social_accounts (id,workspace_id,slug,platform,account_id,account_username,access_token_encrypted,is_active) VALUES ('${id}','${workspace.id}','start-${id}','${platform}','${id}','founder-${platform}','\\x00',true);`,
    );
  const set = await request.post("/api/v1/social-sets", {
    headers: { Authorization: `Bearer ${auth.token}` },
    data: {
      workspace_id: workspace.id,
      name: "Everyday",
      accounts: [{ social_account_id: inSet.id }],
      is_default: true,
    },
  });
  expect(set.ok(), await set.text()).toBe(true);
  await authenticatePage(page, auth.token);
  await page.goto("/");
  await expect(editor(page)).toBeFocused();
  await expect(page.getByRole("tab")).toHaveCount(2);
  await page.waitForLoadState("networkidle");

  // Answers arrive late, and the app after them.
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/_app/**/*.js", async (route) => {
    await held;
    await route.continue();
  });
  const reads: string[] = [];
  await page.route("**/api/v1/**", async (route) => {
    const address = new URL(route.request().url());
    if (route.request().method() === "GET") reads.push(address.pathname + address.search);
    await new Promise((resolve) => setTimeout(resolve, 300));
    await route.continue();
  });
  // What the composer shows in each painted frame on the way to its finished state.
  await page.addInitScript(() => {
    const painted = new Set<string>();
    Object.assign(window, { painted });
    const look = () => {
      if (document.getElementById("post-textarea-0")) {
        const loading = document.querySelector("[data-testid=composer-account-loading]");
        painted.add(
          `${document.querySelectorAll("[role=tab]").length} tabs${loading ? ", loading" : ""}`,
        );
      }
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });

  await page.reload({ waitUntil: "commit" });
  await expect(startField(page)).toBeFocused();
  await expect
    .poll(() => page.evaluate(() => getComputedStyle(document.body).getPropertyValue("--ring")))
    .not.toBe("");
  await expect(startField(page)).toHaveCSS("box-shadow", "none");
  await expect(startField(page)).toHaveCSS("outline-width", "0px");
  const before = {
    text: await textStart(page, "#openpost-start-writing"),
    sidebar: await inlineEnd(page, "#openpost-start-frame [data-part=sidebar]"),
  };

  release();
  await expect(editor(page)).toBeFocused();
  await expect(page.locator("#openpost-start-frame")).toHaveCount(0);
  expect({
    text: await textStart(page, "#post-textarea-0"),
    sidebar: await inlineEnd(page, "[data-start-frame=sidebar]"),
  }).toEqual(before);
  await expect(page.getByRole("tab")).toHaveCount(2);
  await page.waitForLoadState("networkidle");
  expect(
    await page.evaluate(() => [...(window as unknown as { painted: Set<string> }).painted]),
  ).toEqual(["2 tabs"]);
  const start = reads.filter((address) =>
    /\/(app\/bootstrap|accounts|social-sets|voice-profiles|next-slot|setup|capabilities)(\?|$)/.test(
      address,
    ),
  );
  expect(start.length).toBeGreaterThanOrEqual(7);
  expect(start).toEqual([...new Set(start)]);
});
