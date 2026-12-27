import { randomUUID } from "node:crypto";
import { expect, type APIRequestContext, type Page } from "@playwright/test";
import { authenticatePage, createWorkspace, registerUser } from "../app/helpers";

export async function analyticsDaily(
  page: Page,
  request: APIRequestContext,
  record: (page: Page, action: () => Promise<void>) => Promise<void>,
) {
  const { token } = await registerUser(request, "mina@studio.example");
  const workspace = await createWorkspace(request, token, "Studio");
  await authenticatePage(page, token);
  const channel = {
    id: randomUUID(),
    username: "Acorn Studio",
    platform: "youtube",
    status: "ok",
    metrics: {},
    last_synced_at: "2026-08-14T15:00:00Z",
  };
  const source = "youtube_analytics_api";
  const days = [418, 582, 391, 763, 1254, 859, 629, 748, 956, 1442, 940, 1060, 1734, 1270].map(
    (views, i) => ({
      date: `2026-08-${String(i + 1).padStart(2, "0")}`,
      values: {
        report_views: views,
        estimated_watch_time:
          [591, 781, 522, 617, 1702, 965, 745, 985, 1285, 1677, 1488, 1097, 1965, 1532][i]! * 60000,
        subscribers_gained: [5, 9, 7, 13, 22, 12, 10, 9, 13, 17, 11, 15, 21, 19][i],
        subscribers_lost: i % 4,
        report_likes: 16 + ((i * 11) % 23),
        report_comments: 5 + ((i * 7) % 11),
        report_shares: 2 + ((i * 3) % 8),
      },
    }),
  );
  const report = {
    account_id: channel.id,
    platform: channel.platform,
    source,
    current_followers: 12750,
    days,
    metrics: Object.keys(days[0]!.values).map((key) => ({
      key,
      source,
      unit: key === "estimated_watch_time" ? "milliseconds" : "count",
    })),
  };
  const missing = { value: 0, measured: 0 };
  await page.route("**/api/v1/account-features?**", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/v1/analytics?**", (route) =>
    route.fulfill({
      json: {
        accounts: [channel],
        content: [],
        content_total: 0,
        performance: [
          {
            ...channel,
            account_id: channel.id,
            published: 0,
            publication_count: 0,
            visibility: missing,
            engagement: missing,
          },
        ],
        trends: {},
        summary: { visibility: missing, engagement: missing, followers: missing },
        account_daily_report:
          new URL(route.request().url()).searchParams.get("account_id") === channel.id
            ? report
            : undefined,
      },
    }),
  );
  await page.goto(`/analytics?workspace=${workspace.id}&from=2026-08-01&to=2026-08-14`);
  await page.getByRole("button", { name: /Show only .*Acorn Studio/ }).click();
  const watch = page.getByRole("tab", { name: /Watch time/ });
  await expect(watch).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 0));
  await record(page, async () => {
    await watch.click();
    await page.waitForTimeout(1000);
    const chart = page.getByRole("group", { name: "Watch time" });
    await chart.click({ position: { x: 265, y: 90 } });
    await page.waitForTimeout(1400);
    await page.getByRole("tab", { name: /Subscribers gained/ }).click();
    await page.waitForTimeout(1100);
  });
  await expect(page.getByRole("group", { name: "Subscribers gained" })).toBeVisible();
}
