import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { authenticatePage, createPublication, createWorkspace, registerUser } from "./helpers";
import { execute } from "./database";

const TITLE = "It's crazy how all React code looks the same 💀";
const viewports = [
  { name: "desktop", width: 1280, height: 900 },
  { name: "phone", width: 390, height: 844 },
];

async function seed(page: Page, request: Parameters<typeof registerUser>[0]) {
  const auth = await registerUser(request, `inbox-grouping-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, auth.token, "Inbox grouping");
  // Two canonical publications share a title, so only the publication id can tell them apart.
  const launch = await createPublication(request, auth.token, workspace.id, TITLE);
  const repost = await createPublication(request, auth.token, workspace.id, TITLE);
  const threads = randomUUID();
  const bluesky = randomUUID();
  const r = {
    launchThreads: randomUUID(),
    launchBluesky: randomUUID(),
    repostThreads: randomUUID(),
  };
  const urls = {
    launchThreads: "https://www.threads.com/@rodrgds_threads/post/LaunchThreads1",
    launchBluesky: "https://bsky.app/profile/rodrgds.bsky.social/post/3launchbsky",
    repostThreads: "https://www.threads.com/@rodrgds_threads/post/RepostThreads2",
  };
  const c = {
    mathur: randomUUID(),
    sudo: randomUUID(),
    shane: randomUUID(),
    repost: randomUUID(),
  };
  const ws = workspace.id;
  const rendition = (
    id: string,
    publication: string,
    account: string,
    platform: string,
    url: string,
  ) =>
    `INSERT INTO renditions(id,publication_id,social_account_id,target_key,platform,profile,status,external_id,external_url) VALUES('${id}','${publication}','${account}','post','${platform}','short_text','published','${id}','${url}');`;
  const comment = (
    id: string,
    account: string,
    platform: string,
    renditionID: string,
    author: string,
    body: string,
    minutesAgo: number,
  ) =>
    `INSERT INTO engagement_items(id,workspace_id,social_account_id,rendition_id,platform,remote_id,kind,body,author_name,can_reply,remote_created_at,last_seen_at) VALUES('${id}','${ws}','${account}','${renditionID}','${platform}','${id}','comment','${body}','${author}',true,now() - interval '${minutesAgo} minutes',CURRENT_TIMESTAMP);`;
  execute(`
    INSERT INTO social_accounts(id,workspace_id,slug,platform,account_id,account_username,access_token_encrypted,is_active) VALUES
      ('${threads}','${ws}','${threads}','threads','1789','rodrgds_threads','\\x00',true),
      ('${bluesky}','${ws}','${bluesky}','bluesky','did:plc:rodrgds','rodrgds.bsky.social','\\x00',true);
    INSERT INTO account_features(social_account_id,workspace_id,feature,enabled,decided_at) VALUES
      ('${threads}','${ws}','engagement',true,CURRENT_TIMESTAMP),
      ('${bluesky}','${ws}','engagement',true,CURRENT_TIMESTAMP);
    ${rendition(r.launchThreads, launch.id, threads, "threads", urls.launchThreads)}
    ${rendition(r.launchBluesky, launch.id, bluesky, "bluesky", urls.launchBluesky)}
    ${rendition(r.repostThreads, repost.id, threads, "threads", urls.repostThreads)}
    ${comment(c.mathur, threads, "threads", r.launchThreads, "mathurshubham", "Wait till you look at nextjs code", 60)}
    ${comment(c.sudo, threads, "threads", r.launchThreads, "sudoasdk", "Wdym?", 50)}
    ${comment(c.shane, bluesky, "bluesky", r.launchBluesky, "Shane Smith", "That is a crazy React-ion", 5)}
    ${comment(c.repost, threads, "threads", r.repostThreads, "Jo", "Same title, different post", 120)}
  `);
  await authenticatePage(page, auth.token);
  return { c, urls };
}

for (const viewport of viewports) {
  test(`Inbox groups one publication across networks at ${viewport.name} width`, async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);
    const { c, urls } = await seed(page, request);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const writes: string[] = [];
    page.on("request", (req) => {
      const path = new URL(req.url()).pathname;
      if (
        path.startsWith("/api/v1/engagement") &&
        !["GET", "HEAD"].includes(req.method()) &&
        path !== "/api/v1/engagement/refresh"
      )
        writes.push(`${req.method()} ${path}`);
    });
    await page.route("**/api/v1/engagement/refresh", (route) =>
      route.fulfill({ json: { status: "queued", queued: 0, job_ids: [] } }),
    );
    await page.setViewportSize({
      width: viewport.width,
      height: viewport.height,
    });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/inbox/engagement");
    const row = (id: string) => page.locator(`[data-engagement-id="${id}"]`);
    await expect(row(c.repost)).toBeVisible();

    // One section and one heading per canonical publication, even when titles match.
    await expect(page.getByRole("heading", { level: 2, name: TITLE, exact: true })).toHaveCount(2);
    const sections = page.locator("section").filter({
      has: page.getByRole("heading", { level: 2, name: TITLE, exact: true }),
    });
    await expect(sections).toHaveCount(2);
    const launch = sections.filter({ has: row(c.shane) });
    const repost = sections.filter({ has: row(c.repost) });
    await expect(launch).toHaveCount(1);
    await expect(repost).toHaveCount(1);
    for (const id of [c.mathur, c.sudo, c.shane])
      await expect(launch.locator(`[data-engagement-id="${id}"]`)).toHaveCount(1);
    await expect(repost.locator("[data-engagement-id]")).toHaveCount(1);
    await expect(launch.getByRole("heading", { level: 2 })).toHaveCount(1);
    await expect(repost.getByRole("heading", { level: 2 })).toHaveCount(1);

    // Both delivering accounts and their own provider links stay on the shared section.
    await expect(launch).toContainText("rodrgds_threads");
    await expect(launch).toContainText("rodrgds.bsky.social");
    await expect(launch.getByRole("link", { name: "Open post on Threads" })).toHaveAttribute(
      "href",
      urls.launchThreads,
    );
    await expect(launch.getByRole("link", { name: "Open post on Bluesky" })).toHaveAttribute(
      "href",
      urls.launchBluesky,
    );
    await expect(repost.getByRole("link", { name: "Open post on Threads" })).toHaveAttribute(
      "href",
      urls.repostThreads,
    );
    await expect(repost.getByRole("link", { name: /Open post on/ })).toHaveCount(1);
    await expect(repost).not.toContainText("rodrgds.bsky.social");

    // j walks the rows in reading order: the whole publication, then the next one.
    const domOrder = await page
      .locator("[data-engagement-id]")
      .evaluateAll((rows) => rows.map((el) => el.getAttribute("data-engagement-id")));
    expect(domOrder).toHaveLength(4);
    expect(new Set(domOrder.slice(0, 3))).toEqual(new Set([c.mathur, c.sudo, c.shane]));
    expect(domOrder[3]).toBe(c.repost);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    const visited: string[] = [];
    for (let step = 0; step < 4; step++) {
      await page.keyboard.press("j");
      const focused = page.locator("[data-engagement-id]:focus");
      await expect(focused).toHaveCount(1);
      visited.push((await focused.getAttribute("data-engagement-id")) ?? "");
    }
    expect(visited).toEqual(domOrder);

    // Replying from the shared section uses the account that received the comment.
    await row(c.shane).focus();
    await page.keyboard.press("r");
    const shaneReply = row(c.shane).getByRole("textbox", {
      name: "Write a reply…",
      exact: true,
    });
    await expect(shaneReply).toBeFocused();
    await expect(row(c.shane)).toContainText("Replying as @rodrgds.bsky.social");
    await shaneReply.fill("Thanks Shane");
    await expect(
      row(c.shane).getByRole("button", { name: "Send reply", exact: true }),
    ).toBeEnabled();
    await page.keyboard.press("Escape");
    await expect(row(c.shane)).toBeFocused();
    await row(c.mathur).getByRole("button", { name: "Reply", exact: true }).click();
    await expect(row(c.mathur)).toContainText("Replying as @rodrgds_threads");
    await expect(row(c.mathur)).not.toContainText("rodrgds.bsky.social");
    await row(c.mathur).getByRole("textbox").fill("Thanks for reading");
    const send = row(c.mathur).getByRole("button", { name: "Send reply", exact: true });
    await expect
      .poll(() =>
        send.evaluate((el) => {
          const r = el.getBoundingClientRect();
          return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
        }),
      )
      .toBe(true);

    if (process.env.OPENPOST_CAPTURE_LINKS)
      await page.screenshot({
        path: `tmp/ux-review/inbox-grouping-${viewport.name}.png`,
        fullPage: true,
        animations: "disabled",
      });
    await row(c.mathur).getByRole("button", { name: "Cancel", exact: true }).click();

    // Follow-up is a third segment of the read switch, and exactly one segment is selected.
    const views = page.getByTestId("inbox-read-switch");
    const segments = views.getByRole("button");
    await expect(segments).toHaveText(["Unread", "All", "Follow-up"]);
    await expect(views.locator('[aria-pressed="true"]')).toHaveText("Unread");
    await views.getByRole("button", { name: "Follow-up" }).click();
    await expect(page).toHaveURL(/view=follow-up/);
    await expect(views.locator('[aria-pressed="true"]')).toHaveCount(1);
    await expect(views.locator('[aria-pressed="true"]')).toHaveText("Follow-up");
    await views.getByRole("button", { name: "All", exact: true }).click();
    await expect(page).not.toHaveURL(/view=follow-up/);
    await expect(views.locator('[aria-pressed="true"]')).toHaveCount(1);
    await expect(views.locator('[aria-pressed="true"]')).toHaveText("All");
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    if (process.env.OPENPOST_CAPTURE_LINKS)
      await page.screenshot({
        path: `tmp/ux-review/inbox-grouping-${viewport.name}-toolbar.png`,
        animations: "disabled",
      });

    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
}
