import { randomUUID } from "node:crypto";
import { expect } from "@playwright/test";
import { authenticatePage, createWorkspace, registerUser } from "../../app/helpers";
import { execute } from "../../app/database";
import type { FilmScript } from "../films.spec";

const source = "youtube_analytics_api";
const synced = "2026-12-14T18:00:00Z";
const days = [418, 582, 391, 763, 1254, 859, 629, 748, 956, 1442, 940, 1060, 1734, 1270].map(
  (views, i) => ({
    date: `2026-12-${String(i + 1).padStart(2, "0")}`,
    values: {
      report_views: views,
      estimated_watch_time:
        [591, 781, 522, 617, 1702, 965, 745, 985, 1285, 1677, 1488, 1097, 1965, 1532][i]! * 60000,
      subscribers_gained: [5, 9, 7, 13, 22, 12, 10, 9, 13, 17, 11, 15, 21, 19][i],
      subscribers_lost: i % 4,
      report_likes: Math.round(views / 24),
      report_comments: 5 + ((i * 7) % 11),
      report_shares: 2 + ((i * 3) % 8),
    },
  }),
);
const videos = [
  ["Cold brew at home with a jam jar", 5820, 248, 36],
  ["Why your espresso tastes sour", 3640, 152, 28],
  ["Inside our first winter roast", 2410, 103, 19],
  ["Dialling in a new grinder", 1270, 62, 12],
] as const;

export const youtubeChannelAnalytics: FilmScript = {
  name: "youtube-channel-analytics",
  pixelRatio: 1.25,
  async setup({ page, request }) {
    const { token } = await registerUser(request, "maya@roastery.example");
    const workspace = await createWorkspace(request, token, "Northwind Coffee");
    execute("UPDATE users SET display_name='Maya Lin' WHERE email='maya@roastery.example'");
    await authenticatePage(page, token);
    const accounts = ["youtube", "instagram", "threads"].map((platform, i) => ({
      id: randomUUID(),
      platform,
      username: i ? "@northwind.coffee" : "Northwind Coffee",
      status: "ok",
      account_supported: true,
      content_supported: true,
      metrics: { followers: [12750, 4930, 1530][i] },
      last_synced_at: synced,
    }));
    const channel = accounts[0]!;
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
    const content = videos.map(([title, views, likes, comments], i) => {
      const reference = {
        type: "openpost",
        publication_id: randomUUID(),
        rendition_id: randomUUID(),
      };
      return {
        ...reference,
        reference,
        source: "openpost",
        title,
        excerpt: title,
        content_profile: "video",
        platform: "youtube",
        account_id: channel.id,
        username: channel.username,
        published_at: days[10 - i * 3]!.date + "T09:00:00Z",
        status: "ok",
        metric_availability: "available",
        visibility: { value: views, metric: "views" },
        metrics: { views, likes, comments },
        engagement: likes + comments,
        last_synced_at: synced,
      };
    });
    // The cross-network overview excludes YouTube's separate channel report.
    const views = days.map(({ date, values }, i) => {
      const items = accounts.slice(1).map(({ id, platform }, n) => ({
        key: id,
        account_id: id,
        platform,
        label: "Winter menu",
        value: Math.round(values.report_views * (n ? 0.34 : 0.72) + i * 9),
      }));
      return { date, items, value: items[0]!.value + items[1]!.value };
    });
    const posts = accounts.slice(1).map(({ platform }, index) => ({
      publication_id: randomUUID(),
      title: index ? "Roast day at Northwind" : "Winter menu",
      platforms: [platform],
      published_at: "2026-12-01T08:00:00Z",
    }));
    const spans = views.map(({ date, items, value }) => ({
      from: date,
      to: date,
      gained: value,
      posts: items.map((item, i) => ({ ...posts[i], value: item.value })),
    }));
    await page.route("**/api/v1/analytics/top-posts?**", (route) =>
      route.fulfill({
        json: {
          posts,
          spans,
          best_day: spans.reduce((best, d) => (d.gained > best.gained ? d : best)),
        },
      }),
    );
    const followers = views.map(({ date, items }) => {
      const gains = items.map((item) => ({ ...item, value: Math.round(item.value / 120) }));
      return { date, items: gains, value: gains.reduce((sum, item) => sum + item.value, 0) };
    });
    const total = views.reduce((sum, d) => sum + d.value, 0);
    const visible = { value: total, measured: 2 };
    const missing = { value: 0, measured: 0 };
    const performance = accounts.map(({ id, platform, username, metrics }, i) => ({
      account_id: id,
      platform,
      username,
      status: "ok",
      followers: metrics.followers,
      published: 4,
      publication_count: 4,
      visibility: i
        ? { value: views.reduce((sum, d) => sum + d.items[i - 1]!.value, 0), measured: 4 }
        : missing,
      engagement: i ? { value: i === 1 ? 492 : 238, measured: 4 } : missing,
    }));
    await page.route("**/api/v1/account-features?**", (route) => route.fulfill({ json: [] }));
    await page.route("**/api/v1/analytics?**", (route) => {
      const selected = new URL(route.request().url()).searchParams.get("account_id") === channel.id;
      return route.fulfill({
        json: {
          accounts,
          content,
          content_total: content.length,
          performance: selected ? performance.slice(0, 1) : performance,
          trends: {
            visibility: views,
            views,
            followers,
            engagement: views.map((d) => ({
              ...d,
              value: Math.round(d.value / 21),
              items: d.items.map((item) => ({ ...item, value: Math.round(item.value / 21) })),
            })),
          },
          summary: {
            visibility: visible,
            views: visible,
            engagement: { value: 730, measured: 2 },
            followers: {
              value: 6460,
              delta: followers.reduce((sum, d) => sum + d.value, 0),
              measured: 2,
            },
            published: 8,
            impressions: missing,
            reach: missing,
          },
          account_daily_report: selected ? report : undefined,
        },
      });
    });
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "no-preference" });
    await page.goto(`/analytics?workspace=${workspace.id}&from=2026-12-01&to=2026-12-14`);
    await expect(page.getByRole("button", { name: /Show only .*Northwind Coffee/ })).toBeVisible();
    await expect(page.getByText("Winter menu", { exact: true }).first()).toBeVisible();
  },
  async play(film) {
    const { page } = film;
    await film.wait(950);
    await film.click(page.getByRole("button", { name: "Account filter: All accounts" }), {
      settle: 350,
    });
    await film.click(
      page.getByTestId("composer-account-row").filter({ hasText: "Northwind Coffee" }),
      { settle: 350 },
    );
    await page.keyboard.press("Escape");
    const watch = page.getByRole("tab", { name: /Watch time/ });
    await film.until(() => watch.isVisible());
    await film.wait(900);
    for (const name of ["Views", "Watch time", "Subscribers gained"]) {
      if (name !== "Views")
        await film.click(page.getByRole("tab", { name: new RegExp(name) }), { settle: 500 });
      const chart = page.getByRole("group", { name, exact: true });
      await film.move(chart, { anchor: { x: 0.16, y: 0.62 }, ms: 600 });
      await film.move(chart, { anchor: { x: 0.89, y: 0.45 }, ms: 1300, straight: true });
      await film.wait(520);
    }
    const first = page.getByText(videos[0][0], { exact: true }).first();

    await film.click(page.getByRole("button", { name: /Actions for Cold brew at home/ }));
    await film.click(page.getByRole("menuitem", { name: "Show account details" }));
    await film.move(first, { ms: 450, anchor: { x: 1, y: 1 } });
    await film.wait(1350);
  },
};
