import { expect, it } from "vitest";
import type { AnalyticsOverview } from "./analytics";
import { appendAnalyticsContentPage } from "./analytics-overview";

it("keeps the first page’s daily measurements when later posts load", () => {
  const report = {
    account_id: "channel",
    platform: "youtube",
    source: "youtube_analytics_api",
    metrics: [{ key: "report_views", unit: "count", source: "youtube_analytics_api" }],
    days: [{ date: "2026-12-25", values: { report_views: 0 } }],
  };
  const first: Partial<AnalyticsOverview> = {
    account_daily_report: report,
    content_next_cursor: "more",
  };
  const last: Partial<AnalyticsOverview> = {
    account_daily_report: { ...report, days: [] },
  };
  const merged = appendAnalyticsContentPage(first as AnalyticsOverview, last as AnalyticsOverview);
  expect(merged.account_daily_report).toEqual(report);
  expect(merged.content_next_cursor).toBeUndefined();
});
