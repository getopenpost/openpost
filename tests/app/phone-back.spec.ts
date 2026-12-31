import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { execute } from "./database";
import {
  authenticatePage,
  clickComposerDeliveryAction,
  createPublication,
  createWorkspace,
  openComposerPlatformSettings,
  registerUser,
} from "./helpers";

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

async function openPosts(page: Page, request: Parameters<typeof registerUser>[0]) {
  const { token } = await registerUser(request, `phone-back-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, token, "Phone studio");
  await authenticatePage(page, token);
  await page.goto(`/settings?workspace=${workspace.id}`);
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
  await page.goto(`/publications?workspace=${workspace.id}`);
  await expect(page.getByRole("button", { name: "More", exact: true })).toBeVisible();
  return { token, workspace };
}

const position = (page: Page) =>
  page.evaluate(
    () =>
      (window as unknown as { navigation: { currentEntry: { index: number } } }).navigation
        .currentEntry.index,
  );

/** Opening a layer adds its history entry a moment later. */
async function openMore(page: Page) {
  const before = await position(page);
  await page.getByRole("button", { name: "More", exact: true }).tap();
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  await expect.poll(() => position(page)).toBe(before + 1);
  return { menu, before };
}

test("Back closes the open sheet and stays on the page", async ({ page, request }) => {
  await openPosts(page, request);
  const url = page.url();
  const { menu, before } = await openMore(page);

  await page.goBack();
  await expect(menu).toHaveCount(0);
  expect(page.url()).toBe(url);
  expect(await position(page)).toBe(before);

  // The next Back is an ordinary one.
  await page.goBack();
  await expect(page).toHaveURL(/\/settings/);
});

test("a sheet closed by hand leaves no extra Back press behind", async ({ page, request }) => {
  await openPosts(page, request);
  const { menu, before } = await openMore(page);

  await page.touchscreen.tap(195, 60);
  await expect(menu).toHaveCount(0);
  await expect.poll(() => position(page)).toBe(before);
});

test("Back returns to the page after following a link in a sheet", async ({ page, request }) => {
  await openPosts(page, request);
  const { menu, before } = await openMore(page);

  await menu.getByRole("menuitem", { name: "Analytics", exact: true }).tap();
  await expect(page).toHaveURL(/\/analytics/);
  await page.goBack();
  await expect(page).toHaveURL(/\/publications/);
  await expect(page.getByRole("heading", { level: 1, name: "Posts" })).toBeVisible();
  await expect.poll(() => position(page)).toBe(before);

  await page.goForward();
  await expect(page).toHaveURL(/\/analytics/);
  await expect(page.getByRole("heading", { level: 1, name: "Analytics" })).toBeVisible();
});

test("reloading with a sheet open leaves no dead Back press", async ({ page, request }) => {
  await openPosts(page, request);
  const { before } = await openMore(page);

  await page.reload();
  await expect.poll(() => position(page)).toBe(before);
  await expect(page.getByRole("menu")).toHaveCount(0);
});

test("closing a sheet does not cancel a page load that follows it", async ({ page, request }) => {
  await openPosts(page, request);
  await openMore(page);
  // Slower than the history cleanup, like a provider sign-in or checkout page.
  await page.route("**/settings?leaving=1", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 500));
    await route.continue();
  });

  await page.evaluate(() => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    location.assign("/settings?leaving=1");
  });
  await expect(page).toHaveURL(/\/settings/);
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
});

test("the publish bar stays above the tabs, and a sideways phone keeps them", async ({
  page,
  request,
}) => {
  const { token, workspace } = await openPosts(page, request);
  const post = await createPublication(
    request,
    token,
    workspace.id,
    Array.from({ length: 40 }, (_, line) => `Line ${line}`).join("\n"),
  );
  await page.goto(`/publications/${post.id}?workspace=${workspace.id}`);
  const bar = page.getByTestId("mobile-composer-action-bar");
  const tabs = page.locator('[data-slot="mobile-bottom-nav"]');
  await expect(page.getByText("Line 39")).toBeAttached();
  for (const size of [
    { width: 390, height: 844 },
    { width: 844, height: 390 },
  ]) {
    await page.setViewportSize(size);
    await expect(bar).toBeVisible();
    await expect(tabs).toBeVisible();
    await expect
      .poll(async () => {
        const [action, navigation] = await Promise.all([bar.boundingBox(), tabs.boundingBox()]);
        return Math.round(action!.y + action!.height - navigation!.y);
      })
      .toBeLessThanOrEqual(1);
  }
});

test.describe("a new post on a phone", () => {
  test.use({ viewport: { width: 320, height: 800 } });

  const text = (page: Page) => page.getByRole("textbox", { name: "Post text", exact: true });

  /**
   * Writes a new post for one account, two entries into this tab's history. `holdSave` keeps it
   * unsaved, and so without an address of its own, until `save` is called.
   */
  async function writePost(
    page: Page,
    request: Parameters<typeof registerUser>[0],
    { holdSave = false } = {},
  ) {
    let save = () => {};
    if (holdSave) {
      const held = new Promise<void>((resolve) => (save = resolve));
      await page.route("**/api/v1/publications", async (route) => {
        if (route.request().method() === "POST") await held;
        await route.continue();
      });
    }
    const { token } = await registerUser(request, `phone-post-${randomUUID()}@example.com`);
    const workspace = await createWorkspace(request, token, "Phone studio");
    const id = randomUUID();
    execute(
      `INSERT INTO social_accounts (id,workspace_id,slug,platform,account_id,account_username,access_token_encrypted,is_active) VALUES ('${id}','${workspace.id}','studio','linkedin','${id}','studio','',true)`,
    );
    await authenticatePage(page, token);
    await page.goto("/settings");
    await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
    await page.goto("/");
    await text(page).fill("We shipped");
    const account = page.getByRole("tab", { name: /studio/ });
    await account.click();
    await expect(account).toHaveAttribute("aria-selected", "true");
    return { account, before: await position(page), save };
  }

  /** The first save gives the post its own address without loading another page. */
  const takesAddress = (page: Page) =>
    expect(page).toHaveURL(/\/publications\/[\w-]+$/, { timeout: 10_000 });

  /** The composer that opened on `/`, not the page that loads a stored post. */
  const composer = (page: Page) => page.getByTestId("compose-shell");
  const comment = (page: Page) => page.locator("#destination-setting-first_comment");

  async function openSettings(page: Page, before: number) {
    await openComposerPlatformSettings(page);
    await expect(comment(page)).toBeVisible();
    await expect.poll(() => position(page)).toBe(before + 1);
  }

  /** Opens a dialog over a post that is only saved, and given its address, while it is open. */
  async function saveUnderDialog(page: Page, { before, save }: { before: number; save(): void }) {
    await openSettings(page, before);
    expect(new URL(page.url()).pathname).toBe("/");
    save();
    await takesAddress(page);
    expect(await position(page)).toBe(before + 1);
    return page.url();
  }

  /** The post is open on the entry it was written on. Its text comes first: a page still starting has no steady position. */
  async function showsPost(page: Page, before: number, address: string) {
    await expect(text(page)).toHaveText("We shipped");
    await expect.poll(() => position(page)).toBe(before);
    await expect(page).toHaveURL(address);
    await expect(text(page)).toHaveText("We shipped");
  }

  const ways = {
    Escape: (page: Page) => page.keyboard.press("Escape"),
    // A plain history move: the page itself never loads again, so there is no load to wait for.
    Back: (page: Page) => page.evaluate(() => history.back()),
  };

  for (const [way, close] of Object.entries(ways)) {
    test(`${way} closes a dialog over a saved post and keeps the composer`, async ({
      page,
      request,
    }) => {
      const { account, before } = await writePost(page, request);
      await takesAddress(page);
      const address = page.url();
      await openSettings(page, before);

      // Closing with something unsaved used to save it and then load the stored post instead.
      await comment(page).fill("More in the thread");
      const saved = page.waitForResponse(
        (response) =>
          response.request().method() === "PUT" &&
          (response.request().postData() ?? "").includes("More in the thread"),
      );
      await close(page);
      await expect(page.getByRole("dialog")).toHaveCount(0);
      expect((await saved).ok()).toBe(true);
      await expect.poll(() => position(page)).toBe(before);

      await clickComposerDeliveryAction(page, "Schedule");
      await expect(page.getByTestId("schedule-dialog-shell")).toBeVisible();
      await expect(composer(page)).toBeAttached();
      await expect(account).toHaveAttribute("aria-selected", "true");
      expect(page.url()).toBe(address);
    });

    test(`${way} closes a dialog the post was first saved under and keeps its address`, async ({
      page,
      request,
    }) => {
      const post = await writePost(page, request, { holdSave: true });
      const { account, before } = post;
      const address = await saveUnderDialog(page, post);

      await close(page);
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect.poll(() => position(page)).toBe(before);
      await expect(page).toHaveURL(address);
      await expect(composer(page)).toBeAttached();
      await expect(account).toHaveAttribute("aria-selected", "true");

      // The next Back is an ordinary one.
      await page.goBack();
      await expect(page).toHaveURL(/\/settings/);
    });
  }

  test("a dialog that closes while the post is first saved takes one step back", async ({
    page,
    request,
  }) => {
    const { account, before, save } = await writePost(page, request, { holdSave: true });
    await openSettings(page, before);

    // A busy phone takes a moment to step back. Here it takes until the save is through.
    const land = await page.evaluateHandle(() => {
      const go = history.go.bind(history);
      const steps: (number | undefined)[] = [];
      history.go = (delta) => void steps.push(delta);
      return { steps, land: () => steps.splice(0).forEach((delta) => go(delta)) };
    });
    await page.keyboard.press("Escape");
    await expect.poll(() => land.evaluate(({ steps }) => steps.length)).toBe(1);
    const saved = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" && /\/publications$/.test(response.url()),
    );
    save();
    expect((await saved).ok()).toBe(true);
    // Longer than the pause before layers settle, so a second step would be waiting by now.
    await land.evaluate(async ({ land }) => {
      await new Promise((resolve) => setTimeout(resolve, 300));
      land();
    });

    await takesAddress(page);
    expect(await position(page)).toBe(before);
    await expect(composer(page)).toBeAttached();
    await expect(account).toHaveAttribute("aria-selected", "true");
  });

  test("Back opens the post that was written here before leaving", async ({ page, request }) => {
    await writePost(page, request);
    await takesAddress(page);
    const address = page.url();
    await page.getByRole("link", { name: "Today", exact: true }).click();
    await expect(page.getByTestId("today-page")).toBeVisible();

    await page.goBack();
    await expect(page).toHaveURL(address);
    await expect(text(page)).toHaveText("We shipped");
  });

  test("reloading a saved post under an open dialog opens that post", async ({ page, request }) => {
    const { before } = await writePost(page, request);
    await takesAddress(page);
    const address = page.url();
    await openSettings(page, before);

    await page.reload();
    await showsPost(page, before, address);
  });

  for (const startPage of ["compose", "today"]) {
    test(`reloading a post first saved under a dialog opens it when the app starts on ${startPage}`, async ({
      page,
      request,
    }) => {
      const post = await writePost(page, request, { holdSave: true });
      const address = await saveUnderDialog(page, post);
      await page.evaluate((start) => localStorage.setItem("openpost-landing", start), startPage);

      await page.reload();
      await showsPost(page, post.before, address);

      // The next Back is an ordinary one.
      await page.goBack();
      await expect(page).toHaveURL(/\/settings/);
    });
  }

  test("Back and Forward pass over a menu whose link left a saved post", async ({
    page,
    request,
  }) => {
    const { before } = await writePost(page, request);
    await takesAddress(page);
    const address = page.url();
    const { menu } = await openMore(page);
    await menu.getByRole("menuitem", { name: "Analytics", exact: true }).tap();
    await expect(page).toHaveURL(/\/analytics/);

    await page.goBack();
    await showsPost(page, before, address);
    await page.goForward();
    await expect(page).toHaveURL(/\/analytics/);
    await expect(page.getByRole("heading", { level: 1, name: "Analytics" })).toBeVisible();
    await page.goBack();
    await showsPost(page, before, address);

    // Back the moment Analytics is there, before anything had time to settle.
    await page.evaluate(async () => {
      history.forward();
      while (document.querySelector("h1")?.textContent?.trim() !== "Analytics")
        await new Promise(requestAnimationFrame);
      history.back();
    });
    await showsPost(page, before, address);

    await page.goBack();
    await expect(page).toHaveURL(/\/settings/);
  });

  test("Forward onto a closed dialog's entry keeps the address the post took since", async ({
    page,
    request,
  }) => {
    const { before, save } = await writePost(page, request, { holdSave: true });
    await openSettings(page, before);
    await ways.Back(page);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect.poll(() => position(page)).toBe(before);
    save();
    await takesAddress(page);
    const address = page.url();

    // Nothing is left to show there, so the page returns to the post by itself.
    await page.evaluate(() => {
      const landed = new Promise((resolve) =>
        window.addEventListener("popstate", resolve, { once: true }),
      );
      history.forward();
      return landed;
    });
    await expect.poll(() => position(page)).toBe(before);
    await expect(page).toHaveURL(address);
    await expect(text(page)).toHaveText("We shipped");
    await page.reload();
    await expect(text(page)).toHaveText("We shipped");
    await expect(page).toHaveURL(address);
  });

  test("a new post started as a dialog closes does not take the last post's address", async ({
    page,
    request,
  }) => {
    const post = await writePost(page, request, { holdSave: true });
    await saveUnderDialog(page, post);

    // The last post's address follows its dialog down. The tap comes in the same turn as Back, and
    // the wait outlasts the pause before layers settle, because timers keep their order.
    await page
      .locator('[data-slot="mobile-bottom-nav"] button')
      .filter({ hasText: "New" })
      .evaluate(async (newPost: HTMLElement) => {
        const landed = new Promise((resolve) =>
          window.addEventListener("popstate", resolve, { once: true }),
        );
        history.back();
        await landed;
        newPost.click();
        await new Promise((resolve) => setTimeout(resolve, 300));
      });
    await expect(text(page)).toHaveText("");
    expect(await position(page)).toBe(post.before);
    expect(new URL(page.url()).pathname).toBe("/");
  });
});
