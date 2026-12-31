import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { authenticatePage, createPublication, createWorkspace, registerUser } from "./helpers";
import { execute } from "./database";

for (const disable of [false, true]) {
  const title = disable
    ? "disabling a custom domain keeps the new link on the displayed domain"
    : "switching to a managed domain ignores the hidden custom ending";
  test(title, async ({ page, request }) => {
    const { token } = await registerUser(request, `domain-${randomUUID()}@example.com`);
    const workspace = await createWorkspace(request, token, "Link studio");
    const path = "/api/v1/workspaces/" + workspace.id + "/links";
    const custom = {
      id: randomUUID(),
      hostname: "go.studio.example",
      status: "active",
      shared: false,
    };
    await page.route(path + "/domains", async (route) => {
      expect(route.request().postDataJSON()).toEqual({
        action: "disable",
        hostname: custom.hostname,
      });
      custom.status = "disabled";
      await route.fulfill({ json: custom });
    });
    await page.route(
      (url) => url.pathname === path,
      async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        const response = await route.fetch();
        const library = await response.json();
        library.domains.push(custom);
        return route.fulfill({ response, json: library });
      },
    );
    await authenticatePage(page, token);
    await page.goto("/analytics/links");
    await page.getByRole("button", { name: "New link", exact: true }).first().click();
    await page.locator("#link-destination").fill("https://studio.example.com/prints");
    const domain = page.locator("#link-domain");
    await domain.click();
    await page.getByRole("option", { name: "go.studio.example" }).click();
    await page.locator("#link-slug").fill("two words");
    await expect(page.locator("#link-slug")).toHaveAttribute("aria-invalid", "true");
    if (disable) {
      await page.getByRole("button", { name: "Link domains", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Link domains" });
      await dialog.getByRole("button", { name: "Actions for " + custom.hostname }).click();
      await page.getByRole("menuitem", { name: "Disable", exact: true }).click();
      await page.getByRole("button", { name: "Disable", exact: true }).click();
      await expect(dialog.getByText("Disabled", { exact: true })).toBeVisible();
      await dialog.getByRole("button", { name: "Done" }).click();
      await expect(
        page
          .getByRole("dialog", { name: "New link" })
          .locator("form")
          .getByText("go.example.net", { exact: true }),
      ).toBeVisible();
    } else {
      await domain.click();
      await page.getByRole("option", { name: "go.example.net" }).click();
    }
    await expect(page.locator("#link-slug")).toHaveCount(0);
    const sent = page.waitForRequest(
      (r) => new URL(r.url()).pathname === path && r.method() === "POST",
    );
    await page.getByRole("button", { name: "Create link", exact: true }).click();
    expect((await sent).postDataJSON().links[0].domain).toBe("go.example.net");
    await expect(page.locator("#link-destination")).toHaveCount(0);
    await expect(page.getByTestId("link-library")).toContainText("go.example.net");
  });
}

test("tracking fields scroll clear of the create button", async ({ page, request }) => {
  const { token } = await registerUser(request, `small-link-${randomUUID()}@example.com`);
  await createWorkspace(request, token, "Link studio");
  await authenticatePage(page, token);
  await page.setViewportSize({ width: 800, height: 720 });
  await page.goto("/analytics/links");
  await page.getByRole("button", { name: "New link", exact: true }).first().click();
  await page.locator("#link-destination").fill("https://acorn.example/spring");
  await page.getByRole("button", { name: "Tracking (UTM)", exact: true }).click();
  await page.locator("#link-utm-source").fill("newsletter");
  const preview = page.getByText("https://acorn.example/spring?utm_source=newsletter", {
    exact: true,
  });
  await preview.scrollIntoViewIfNeeded();
  await expect(preview).toBeInViewport({ ratio: 1 });
  const create = page.getByRole("button", { name: "Create link", exact: true });
  const button = await create.boundingBox();
  const url = await preview.boundingBox();
  expect(url!.y + url!.height).toBeLessThanOrEqual(button!.y);
});

test("create a short link, inspect its results and open a historical post", async ({
  page,
  request,
}) => {
  const auth = await registerUser(request, `link-report-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, auth.token, "Launch studio");
  const account = randomUUID();
  const destination = "https://studio.example.com/releases?utm_source=blog#intro";
  execute(
    `INSERT INTO social_accounts (id,workspace_id,slug,platform,account_id,account_username,access_token_encrypted,is_active) VALUES ('${account}','${workspace.id}','launch','bluesky','${account}','studio.bsky.social','\\x00',true)`,
  );
  const publication = await createPublication(
    request,
    auth.token,
    workspace.id,
    "Our new release " + destination,
    { title: "Product launch", renditions: [{ social_account_id: account }] },
  );
  await authenticatePage(page, auth.token);
  await page.goto(`/analytics/links?workspace=${workspace.id}`);
  await page.getByRole("button", { name: "New link", exact: true }).first().click();
  await page.locator("#link-destination").fill(destination);
  await page.getByRole("button", { name: "Use your own domain" }).click();
  const setup = page.getByRole("dialog", { name: "Link domains" });
  await expect(setup).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(setup).toBeHidden();
  await expect(page.locator("#link-destination")).toHaveValue(destination);
  await page.locator("#link-title").fill("Product launch");
  if (process.env.OPENPOST_CAPTURE_LINKS)
    await page.screenshot({ animations: "disabled", path: "tmp/links-ux-mockups/create-live.png" });
  const created = page.waitForResponse(
    (r) => r.request().method() === "POST" && r.url().endsWith("/links"),
  );
  await page.getByRole("button", { name: "Create link", exact: true }).click();
  const response = await created;
  expect(response.ok(), await response.text()).toBeTruthy();
  const {
    links: [link],
  } = await response.json();
  expect(link.short_url).toMatch(/^https:\/\/go\.example\.net\/[a-zA-Z0-9]+$/);
  const row = page.getByTestId("link-library").getByRole("link", { name: /Product launch/ });
  await expect(row).toBeVisible();
  const mapping = JSON.stringify([
    {
      account_id: account,
      url: destination,
      short_url: link.short_url,
      link_id: link.id,
      start: 16,
      end: 16 + destination.length,
    },
  ]);
  execute(`UPDATE publication_segments SET settings_json=jsonb_build_object('tracked_links','${mapping}'::jsonb) WHERE publication_id='${publication.id}';
 UPDATE renditions SET body='Our new release ${link.short_url}',status='published' WHERE publication_id='${publication.id}';
 UPDATE tracked_link_placements SET published_at=now()-interval '7 days' WHERE publication_id='${publication.id}';
 UPDATE publications SET status='published',actual_run_at=now()-interval '7 days' WHERE id='${publication.id}';
 INSERT INTO analytics_rendition_snapshots (id,workspace_id,publication_id,rendition_id,social_account_id,platform,metrics_json,capture_key,captured_at)
 SELECT '${randomUUID()}','${workspace.id}',publication_id,id,social_account_id,platform,'{"impressions":1824,"likes":72,"clicks":23}','launch',now() FROM renditions WHERE publication_id='${publication.id}';
 INSERT INTO tracked_link_rollups (link_id,day,published,dimension,label,clicks,partial,updated_at)
 SELECT '${link.id}',current_date-i,true,'total','',1+i%4,false,now() FROM generate_series(0,6) AS i;
 INSERT INTO tracked_link_rollups (link_id,day,published,dimension,label,clicks,partial,updated_at) VALUES
 ('${link.id}',current_date,true,'referrer','bsky.app',16,false,now()),
 ('${link.id}',current_date,true,'browser','Safari',10,false,now()),
 ('${link.id}',current_date,true,'browser','Firefox',6,false,now()),
 ('${link.id}',current_date,true,'country','PT',12,false,now()),
 ('${link.id}',current_date,true,'country','US',4,false,now()),
 ('${link.id}',current_date,true,'device','mobile',16,false,now()),
 ('${link.id}',current_date,true,'os','iOS',16,false,now()),
 ('${link.id}',current_date,true,'hour','09',6,false,now()),
 ('${link.id}',current_date,true,'hour','14',10,false,now());`);
  await page.reload();
  await expect(
    page
      .getByTestId("link-library")
      .getByRole("listitem")
      .filter({ has: page.getByRole("link", { name: /Product launch/ }) }),
  ).toContainText("16");
  if (process.env.OPENPOST_CAPTURE_LINKS)
    await page.screenshot({
      animations: "disabled",
      path: "tmp/links-ux-mockups/library-live.png",
    });
  await row.click();
  const report = page.getByTestId("click-report");
  for (const name of [
    "Referring sites",
    "Countries",
    "Browsers",
    "Operating systems",
    "Devices",
    "Time of day (workspace time)",
  ]) {
    await expect(report.getByRole("heading", { name, exact: true })).toBeVisible();
  }
  await expect(report.getByRole("listitem").filter({ hasText: "Portugal" })).toContainText("75%");
  await expect(page.getByText("bsky.app", { exact: true })).toBeVisible();
  if (process.env.OPENPOST_CAPTURE_LINKS)
    await page.screenshot({ animations: "disabled", path: "tmp/links-ux-mockups/report-live.png" });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByText("bsky.app", { exact: true })).toBeVisible();
  await expect(report.getByText("Peak day", { exact: true })).toBeVisible();
  // The charts measure their new width after the resize.
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBeLessThanOrEqual(390);
  if (process.env.OPENPOST_CAPTURE_LINKS)
    await page.screenshot({
      animations: "disabled",
      path: "tmp/links-ux-mockups/report-mobile.png",
    });
  await page.goto(`/publications/${publication.id}?workspace_id=${workspace.id}`);
  await expect(page.getByTestId("post-destinations").getByRole("listitem")).toContainText("23");
  await expect(page.getByText("No date yet", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Tracked link clicks", { exact: true }).first()).toBeVisible();
  if (process.env.OPENPOST_CAPTURE_LINKS)
    await page.screenshot({ animations: "disabled", path: "tmp/links-ux-mockups/post-mobile.png" });
  const downloading = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export CSV" }).click();
  const csv = await readFile(await (await downloading).path(), "utf8");
  expect(csv).toContain(`link,${link.short_url},16`);
  expect(csv).not.toContain(link.id);
  await page.setViewportSize({ width: 1330, height: 940 });
  if (process.env.OPENPOST_CAPTURE_LINKS)
    await page.screenshot({ animations: "disabled", path: "tmp/links-ux-mockups/post-live.png" });
});

test("split destinations show the traffic share of each weight", async ({ page, request }) => {
  const auth = await registerUser(request, `split-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, auth.token, "Studio");
  const targets = [
    { url: "https://studio.example.com/a", weight: 3 },
    { url: "https://studio.example.com/b", weight: 2 },
  ];
  const created = await request.post(`/api/v1/workspaces/${workspace.id}/links`, {
    headers: { Authorization: `Bearer ${auth.token}` },
    data: { request_id: randomUUID(), links: [{ destination: targets[0].url, targets }] },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const {
    links: [link],
  } = await created.json();
  await authenticatePage(page, auth.token);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/analytics/links/${link.id}`);
  await expect(page.locator("dd")).toHaveText([
    "https://studio.example.com/a · 60%",
    "https://studio.example.com/b · 40%",
  ]);
});

test("pasting offers tracking but only an explicit choice creates the link", async ({
  page,
  request,
}) => {
  const auth = await registerUser(request, `link-paste-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, auth.token, "Studio");
  const account = randomUUID();
  execute(
    `INSERT INTO social_accounts (id,workspace_id,slug,platform,account_id,account_username,access_token_encrypted,is_active) VALUES ('${account}','${workspace.id}','studio','bluesky','${account}','author.bsky.social','\\x00',true)`,
  );
  const publication = await createPublication(request, auth.token, workspace.id, "Launch 🚀", {
    renditions: [{ social_account_id: account }],
  });
  await authenticatePage(page, auth.token);
  await page.goto(`/publications/${publication.id}?workspace_id=${workspace.id}`);
  const editor = page.getByRole("textbox", { name: "Post text", exact: true }).first();
  await expect(editor).toContainText("Launch");
  await editor.click();
  await editor.press("End");
  await editor.evaluate((element) => {
    const transfer = new DataTransfer();
    transfer.setData("text/plain", " https://studio.example.com/new");
    element.dispatchEvent(
      new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: transfer }),
    );
  });
  const track = page.getByRole("button", { name: "Track", exact: true });
  await expect(track).toBeVisible();
  if (process.env.OPENPOST_CAPTURE_LINKS)
    await page.screenshot({ animations: "disabled", path: "tmp/links-ux-mockups/paste-live.png" });
  expect(
    execute(`SELECT count(*) FROM tracked_links WHERE workspace_id='${workspace.id}'`).trim(),
  ).toBe("0");
  const saved = page.waitForResponse(
    (r) =>
      r.request().method() === "PUT" &&
      r.url().endsWith("/publications/" + publication.id) &&
      Boolean(r.request().postData()?.includes("short_url")),
  );
  await track.click();
  const update = await saved;
  expect(update.ok(), await update.text()).toBeTruthy();
  await expect
    .poll(() =>
      execute(
        `SELECT settings_json->'tracked_links'->0->>'short_url' FROM publication_segments WHERE publication_id='${publication.id}'`,
      ).trim(),
    )
    .toMatch(/^https:\/\/go\.example\.net\//);
  await expect(editor).toContainText("https://studio.example.com/new");
  await page.reload();
  await expect(editor).toContainText("https://studio.example.com/new");
  const shortURL = execute(
    `SELECT settings_json->'tracked_links'->0->>'short_url' FROM publication_segments WHERE publication_id='${publication.id}'`,
  );
  await expect(page.getByRole("complementary", { name: "Preview" })).toContainText(shortURL);
  if (process.env.OPENPOST_CAPTURE_LINKS)
    await page.screenshot({
      animations: "disabled",
      path: "tmp/links-ux-mockups/tracked-live.png",
    });
  await page.setViewportSize({ width: 320, height: 740 });
  await page.getByRole("button", { name: "1 tracked", exact: true }).first().click();
  await expect(page.getByRole("dialog")).toBeVisible();
  if (process.env.OPENPOST_CAPTURE_LINKS)
    await page.screenshot({
      animations: "disabled",
      path: "tmp/links-ux-mockups/tracking-dialog-mobile.png",
    });
  await page.getByRole("button", { name: "Use original URL", exact: true }).click();
  await expect
    .poll(() =>
      execute(
        `SELECT coalesce(jsonb_array_length(settings_json->'tracked_links'),0) FROM publication_segments WHERE publication_id='${publication.id}'`,
      ).trim(),
    )
    .toBe("0");
  await page.reload();
  await expect(editor).toContainText("https://studio.example.com/new");
  await expect(page.getByRole("button", { name: "1 tracked", exact: true })).toHaveCount(0);
});

test("a workspace admin can read DNS records and reconnect a disabled domain on a phone", async ({
  page,
  request,
}) => {
  const auth = await registerUser(request, `link-dns-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, auth.token, "Studio");
  const hostname = "news.studio.example.com";
  await page.setViewportSize({ width: 390, height: 844 });
  await authenticatePage(page, auth.token);
  await page.goto(`/analytics/links?workspace=${workspace.id}`);
  await page.getByRole("button", { name: "More options", exact: true }).first().click();
  await page.getByRole("menuitem", { name: "Link domains" }).click();
  const dialog = page.getByRole("dialog", { name: "Link domains" });
  await dialog.getByPlaceholder("go.example.com").fill(hostname);
  await dialog.getByRole("button", { name: "Add domain" }).click();
  const challenge = dialog.getByText(/^openpost-verify=/);
  await expect(challenge).toBeVisible();
  const old = await challenge.innerText();
  await expect(dialog.getByRole("button", { name: "Copy DNS records" })).toBeVisible();
  await expect(dialog.getByText(/DNS only.*make .*the default/i)).toBeVisible();
  expect(
    await dialog
      .getByRole("button")
      .evaluateAll((buttons) =>
        buttons.every((button) => button.scrollWidth <= button.clientWidth + 1),
      ),
  ).toBe(true);
  await expect(dialog.getByText("_openpost." + hostname, { exact: true })).toBeVisible();
  if (process.env.OPENPOST_CAPTURE_LINKS)
    await page.screenshot({
      animations: "disabled",
      path: "tmp/links-ux-mockups/domain-mobile.png",
    });
  const actions = dialog.getByRole("button", { name: "Actions for " + hostname });
  await actions.click();
  await page.getByRole("menuitem", { name: "Disable", exact: true }).click();
  await page.getByRole("button", { name: "Disable", exact: true }).click();
  await expect(challenge).toHaveCount(0);
  await actions.click();
  await page.getByRole("menuitem", { name: "Reconnect", exact: true }).click();
  await expect(challenge).toBeVisible();
  await expect(challenge).not.toHaveText(old);
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
});
