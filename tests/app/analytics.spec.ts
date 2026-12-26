import { execute } from "./database";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { authenticatePage, createPublication, createWorkspace, registerUser } from "./helpers";

test.describe("analytics date range", () => {
  test.describe(`analytics dates light 1280`, () => {
    test.use({ colorScheme: "light", hasTouch: false });
    test("presets and custom dates apply complete ranges and cancel safely", async ({
      page,
      request,
    }) => {
      const { token } = await registerUser(request, `dates-${randomUUID()}@example.com`);
      const workspace = await createWorkspace(request, token, "Analytics dates");
      await authenticatePage(page, token);
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      const ranges: { days: string | null; from: string | null; to: string | null }[] = [];
      await page.route("**/api/v1/account-features?**", (route) => route.fulfill({ json: [] }));
      await page.route("**/api/v1/analytics?**", (route) => {
        const q = new URL(route.request().url()).searchParams;
        ranges.push({ days: q.get("days"), from: q.get("from"), to: q.get("to") });
        return route.fulfill({
          json: {
            range_days: Number(q.get("days")),
            // Range controls appear once the workspace has an analytics account.
            accounts: [
              {
                id: "dates-account",
                platform: "bluesky",
                username: "dates",
                status: "ready",
                account_supported: true,
                content_supported: true,
                stale: false,
                follower_series: [],
                metric_metadata: {},
                metrics: {},
                missing_account_scopes: [],
                missing_content_scopes: [],
              },
            ],
            content: [],
            insights: [],
            posts: [],
            period_totals: { visibility: { value: 48 }, engagement: { value: 0 } },
            trends: {
              visibility: q.has("from")
                ? [12, 36].map((value, index) => ({
                    date: `2026-07-${21 + index}`,
                    value,
                    items: [
                      { key: "private-id", label: "Private post", platform: "bluesky", value },
                    ],
                  }))
                : [],
            },
            summary: {
              followers: { value: 0, measured: 0 },
              engagement: { value: 0, measured: 0 },
              views: { value: 0, measured: 0 },
              impressions: { value: 0, measured: 0 },
              reach: { value: 0, measured: 0 },
              published: 0,
            },
          },
        });
      });
      await page.goto(`/analytics?workspace=${workspace.id}`);
      const trigger = page.getByRole("button", { name: /^Reporting window:/ });
      const share = page.getByRole("button", { name: "Share chart" });
      await expect(trigger).toContainText("30 days");
      await expect(page.getByTestId("analytics-performance-chart")).toContainText(
        "No daily changes",
      );
      await expect(share).toHaveCount(0);
      await trigger.click();
      await page.getByRole("button", { name: "Last year", exact: true }).click();
      await expect.poll(() => ranges.at(-1)).toEqual({ days: "365", from: null, to: null });
      await trigger.click();
      await page.getByRole("button", { name: "All time", exact: true }).click();
      await expect.poll(() => ranges.at(-1)).toEqual({ days: "0", from: null, to: null });
      await trigger.focus();
      await trigger.press("Enter");
      await page.getByRole("button", { name: "Custom range", exact: true }).click();
      await page.getByLabel("From", { exact: true }).fill("2026-07-21");
      await page.getByLabel("To", { exact: true }).fill("2026-07-22");
      expect(ranges.at(-1)).toEqual({ days: "0", from: null, to: null });
      await page.getByRole("button", { name: "Apply", exact: true }).click();
      await expect
        .poll(() => ranges.at(-1))
        .toEqual({ days: "30", from: "2026-07-21", to: "2026-07-22" });
      await trigger.click();
      await page.getByLabel("To", { exact: true }).fill("2026-07-20");
      await expect(page.getByRole("button", { name: "Apply", exact: true })).toBeDisabled();
      await page.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(trigger).toBeFocused();
      expect(ranges.at(-1)).toEqual({ days: "30", from: "2026-07-21", to: "2026-07-22" });
      await share.press("Enter");
      const dialog = page.getByRole("dialog", { name: "Share chart" });
      const download = page.waitForEvent("download");
      await dialog.getByRole("button", { name: "Download PNG" }).click();
      const file = await download;
      expect(file.suggestedFilename()).toBe("openpost-views-2026-07-21_2026-07-22.png");
      const bytes = await readFile(await file.path());
      expect(bytes.subarray(0, 8)).toEqual(Buffer.from("89504e470d0a1a0a", "hex"));
      // Check the downloaded plot itself. The second day has triple the first day's value,
      // so more of the ink on the light card sits in the right half.
      const [left, right] = await page.evaluate(async (png) => {
        const bitmap = await createImageBitmap(
          new Blob([Uint8Array.from(atob(png), (c) => c.charCodeAt(0))]),
        );
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const context = canvas.getContext("2d")!;
        context.drawImage(bitmap, 0, 0);
        return [0.1, 0.5].map((x) => {
          const { data } = context.getImageData(
            bitmap.width * x,
            bitmap.height * 0.25,
            bitmap.width * 0.4,
            bitmap.height * 0.6,
          );
          let inked = 0;
          for (let i = 0; i < data.length; i += 4) {
            const [r, g, b] = [data[i], data[i + 1], data[i + 2]];
            // Text and grid lines are grey. The plot is the theme's colour.
            if (Math.max(r, g, b) - Math.min(r, g, b) > 60) inked++;
          }
          return inked;
        });
      }, bytes.toString("base64"));
      expect(left).toBeGreaterThan(0);
      expect(right).toBeGreaterThan(left);
      expect(errors).toEqual([]);
    });
  });
});

test.describe("analytics layout", () => {
  test("native repurpose restores its authorized Workspace before resolving the source", async ({
    page,
    request,
  }) => {
    const { token } = await registerUser(request, `analytics-handoff-${randomUUID()}@example.com`);
    const first = await createWorkspace(request, token, "Browser workspace");
    const target = await createWorkspace(request, token, "Native workspace");
    await authenticatePage(page, token);
    await page.addInitScript((workspace) => {
      localStorage.setItem("openpost_current_workspace", JSON.stringify(workspace));
    }, first);
    const reads: string[] = [];
    await page.route("**/api/v1/account-features?**", (route) => route.fulfill({ json: [] }));
    await page.route("**/api/v1/analytics?**", (route) => {
      reads.push(new URL(route.request().url()).searchParams.get("workspace_id") ?? "");
      return route.fulfill({
        json: {
          range_days: 30,
          publication_total: 0,
          content_total: 0,
          accounts: [],
          content: [],
          publications: [],
          insights: [],
          takeaways: [],
          performance: [],
          highlights: [],
          visibility_breakdown: [],
          follower_series: [],
          trends: { followers: [], engagement: [], views: [], visibility: [] },
          summary: {
            followers: { value: 0, measured: 0 },
            engagement: { value: 0, measured: 0 },
            views: { value: 0, measured: 0 },
            visibility: { value: 0, measured: 0 },
            impressions: { value: 0, measured: 0 },
            reach: { value: 0, measured: 0 },
            published: 0,
          },
        },
      });
    });
    let resolved: Record<string, unknown> | undefined;
    await page.route("**/api/v1/analytics/repurpose", (route) => {
      resolved = route.request().postDataJSON();
      return route.fulfill({
        status: 422,
        json: { detail: "Source fixture reached" },
      });
    });
    const source = {
      type: "openpost",
      publication_id: randomUUID(),
      rendition_id: randomUUID(),
    };
    const query = new URLSearchParams({
      workspace: target.id,
      repurpose_type: source.type,
      repurpose_publication_id: source.publication_id,
      repurpose_rendition_id: source.rendition_id,
      days: "30",
    });
    await page.goto(`/analytics?${query}`);
    await expect
      .poll(() => resolved, { timeout: 15_000 })
      .toEqual({
        workspace_id: target.id,
        reference: source,
        range: { days: 30 },
      });
    expect(reads).toContain(target.id);
    expect(page.url()).not.toContain("repurpose_type");
  });
});

test("repurpose opens Write with AI and saves nothing", async ({ page, request }) => {
  const { token } = await registerUser(request, `repurpose-posts-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, token, "Launch studio");
  await page.context().addCookies([
    {
      name: "openpost_session",
      value: token,
      domain: "127.0.0.1",
      path: "/",
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  const source = "A guide to our launch in Lisbon";
  await page.route("**/api/v1/analytics/repurpose", (route) =>
    route.fulfill({
      json: {
        handoff_id: randomUUID(),
        workspace_id: workspace.id,
        source_text: source,
        destination_account_ids: [],
        provenance: {
          origin: "openpost",
          platform: "bluesky",
          published_at: "2026-12-01T10:00:00Z",
        },
        evidence: [],
      },
    }),
  );
  const written: string[] = [];
  page.on("request", (sent) => {
    if (sent.method() === "POST" && /\/api\/v1\/publications(\?|$)/.test(sent.url()))
      written.push(sent.url());
  });
  const query = new URLSearchParams({
    workspace: workspace.id,
    repurpose_type: "openpost",
    repurpose_publication_id: randomUUID(),
    repurpose_rendition_id: randomUUID(),
  });
  await page.goto(`/analytics?${query}`);
  const dialog = page.getByRole("dialog", { name: "Write with AI" });
  await expect(
    dialog.getByRole("textbox", { name: "What do you want to post about?" }),
  ).toHaveValue(source);
  await expect(page).toHaveURL(/\/analytics/);
  expect(written).toEqual([]);
});

test("all accounts shows the full count in the phone filter", async ({ page, request }) => {
  const { token } = await registerUser(request, `analytics-selection-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, token, "Analytics selection");
  for (const handle of ["launch", "studio"]) {
    const id = randomUUID();
    execute(`INSERT INTO social_accounts (id,workspace_id,slug,platform,account_id,account_username,access_token_encrypted,is_active)
      VALUES ('${id}','${workspace.id}','${handle}','bluesky','${id}','${handle}.bsky.social','\\x00',true)`);
  }
  await authenticatePage(page, token);
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto("/analytics");
  await page.getByRole("button", { name: "Account filter: All accounts" }).click();
  await expect(page.getByText("2 of 2 selected", { exact: true })).toBeVisible();
  await page
    .getByText("studio.bsky.social", { exact: false })
    .filter({ visible: true })
    .last()
    .click();
  await expect(page.getByText("1 of 2 selected", { exact: true })).toBeVisible();
  if (process.env.OPENPOST_CAPTURE_LINKS)
    await page.screenshot({
      path: "tmp/ux-review/analytics-selection.png",
      animations: "disabled",
    });
});

test("freshness warnings keep manual repurposing available", async ({ page, request }) => {
  const { token } = await registerUser(request, `freshness-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, token, "Launch studio");
  await authenticatePage(page, token);
  const title = "Join our livestream this Friday";
  const publication = await createPublication(request, token, workspace.id, title);
  const account = randomUUID();
  const id = randomUUID();
  execute(`INSERT INTO social_accounts (id,workspace_id,slug,platform,account_id,account_username,access_token_encrypted,is_active)
    VALUES ('${account}','${workspace.id}','studio','bluesky','${account}','studio.bsky.social','\\x00',true);
    UPDATE publications SET status='published',actual_run_at=now()-interval '1 hour' WHERE id='${publication.id}';
    INSERT INTO renditions (id,publication_id,social_account_id,target_key,platform,profile,status,body)
    VALUES ('${id}','${publication.id}','${account}','post','bluesky','short_text','published','${title}');
    INSERT INTO analytics_sync_states (id,workspace_id,subject_type,subject_id,social_account_id,platform,status,metrics_json,last_success_at)
    VALUES ('rendition:${id}','${workspace.id}','rendition','${id}','${account}','bluesky','ok','{"views":184,"likes":42}',now());`);
  const reference = { type: "openpost", publication_id: publication.id, rendition_id: id };
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  const finding = { freshness: "time_sensitive", evaluated_at: new Date().toISOString() };
  let checked: unknown;
  await page.route("**/api/v1/analytics/repurpose/freshness", (route) => {
    checked = route.request().postDataJSON();
    return route.fulfill({ json: finding });
  });
  await page.route("**/api/v1/analytics?**", async (route) => {
    const data = await (await route.fetch()).json();
    if (checked)
      for (const entry of [...data.content, ...data.highlights]) entry.freshness = finding;
    await route.fulfill({ json: data });
  });
  await page.goto(`/analytics?workspace=${workspace.id}`);
  const highlight = page.getByTestId("analytics-highlight");
  await expect(highlight).toHaveCount(1);
  const actions = highlight.getByRole("button", { name: /^Actions for/ });
  await actions.focus();
  await actions.press("Enter");
  await page.getByRole("menuitem", { name: "Check freshness" }).click();
  await expect(highlight.getByText("Time-sensitive wording")).toBeVisible();
  expect(checked).toEqual({ workspace_id: workspace.id, reference });
  await expect(
    highlight.getByText("Review dates and offers before reusing this post."),
  ).toBeVisible();
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 820 });
    await page.emulateMedia({
      colorScheme: width === 390 ? "dark" : "light",
      reducedMotion: "reduce",
    });
    // The menu button hangs 8px into the gutter so its dots line up with the page edge.
    expect(await highlight.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(
      8,
    );
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
  }
  await actions.click();
  await page.getByRole("menuitem", { name: "Repurpose", exact: true }).click();
  await expect(
    page
      .getByRole("dialog", { name: "Write with AI" })
      .getByRole("textbox", { name: "What do you want to post about?" }),
  ).toHaveValue(title);
  expect(errors).toEqual([]);
});

test("the chart shows before the posts behind it, and names them for any day", async ({
  page,
  request,
}) => {
  const { token } = await registerUser(request, `behind-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, token, "Posts behind a day");
  await authenticatePage(page, token);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const account = { id: "behind-account", platform: "bluesky", username: "behind" };
  const measured = { value: 48, measured: 2 };
  const none = { value: 0, measured: 0 };
  await page.route("**/api/v1/account-features?**", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/v1/analytics?**", (route) =>
    route.fulfill({
      json: {
        accounts: [
          {
            ...account,
            status: "ok",
            account_supported: true,
            content_supported: true,
            metrics: {},
            follower_series: [],
            last_synced_at: "2026-07-23T09:00:00Z",
          },
        ],
        content: [],
        insights: [],
        posts: [],
        period_totals: { visibility: { value: 48 }, engagement: { value: 0 } },
        trends: {
          visibility: [12, 36].map((value, index) => ({
            date: `2026-07-${21 + index}`,
            value,
            items: [
              {
                key: account.id,
                account_id: account.id,
                label: "behind",
                platform: "bluesky",
                value,
              },
            ],
          })),
        },
        summary: {
          visibility: measured,
          followers: none,
          engagement: none,
          views: measured,
          impressions: none,
          reach: none,
          published: 2,
        },
      },
    }),
  );
  const post = (id: string, title: string) => ({
    publication_id: id,
    title,
    published_at: "2026-07-20T09:00:00Z",
    platforms: ["bluesky"],
  });
  const day = (date: string, id: string, value: number) => ({
    from: date,
    to: date,
    gained: value,
    posts: [{ publication_id: id, platforms: ["bluesky"], value }],
  });
  const asked: URLSearchParams[] = [];
  let failing = true;
  await page.route("**/api/v1/analytics/top-posts?**", (route) => {
    asked.push(new URL(route.request().url()).searchParams);
    if (failing) return route.fulfill({ status: 500, json: { status: 500 } });
    return route.fulfill({
      json: {
        best_day: day("2026-07-22", "launch", 36),
        spans: [day("2026-07-21", "tip", 12), day("2026-07-22", "launch", 36)],
        posts: [post("tip", "A small tip"), post("launch", "Launch day")],
      },
    });
  });
  await page.goto(`/analytics?workspace=${workspace.id}&from=2026-07-21&to=2026-07-22`);
  const movers = page.getByTestId("analytics-movers");
  await expect(page.getByTestId("analytics-performance-chart")).toBeVisible();
  // A failed read of the posts leaves the chart alone and can be tried again.
  const retry = movers.getByRole("button", { name: "Try again" });
  await expect(retry).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("button", { name: "Share chart" })).toBeVisible();
  failing = false;
  await retry.click();
  await expect(movers.getByRole("link")).toContainText("Launch day");
  expect(Object.fromEntries(asked.at(-1)!)).toMatchObject({
    workspace_id: workspace.id,
    from: "2026-07-21",
    to: "2026-07-22",
    measure: "visibility",
    step: "1",
  });

  const before = asked.length;
  const chart = page.getByTestId("analytics-performance-chart").locator("[tabindex='0']").first();
  await chart.focus();
  await chart.press("Home");
  await expect(movers.getByRole("link")).toContainText("A small tip");
  await expect(movers.getByRole("link")).toHaveAttribute("href", /\/publications\/tip$/);
  await chart.press("End");
  await expect(movers.getByRole("link")).toContainText("Launch day");
  expect(asked.length, "moving between days asks the server nothing").toBe(before);
});
