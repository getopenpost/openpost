import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, type APIRequestContext, type Page } from "@playwright/test";
import { authenticatePage, createWorkspace, registerUser } from "../app/helpers";

export async function analyticsShare(
  page: Page,
  request: APIRequestContext,
  record: (page: Page, action: () => Promise<void>) => Promise<void>,
) {
  const { token } = await registerUser(request, "mina@studio.example");
  const workspace = await createWorkspace(request, token, "Studio");
  await authenticatePage(page, token);
  const accounts = ["linkedin", "bluesky"].map((platform) => ({
    id: randomUUID(),
    platform,
    username: "studio",
    status: "ok",
    account_supported: true,
    content_supported: true,
    metrics: {},
    follower_series: [],
    last_synced_at: "2026-08-14T15:00:00Z",
  }));
  function trend(values: number[]) {
    return values.map((value, i) => {
      const first = Math.round(value * (0.32 + (i % 5) * 0.1));
      return {
        date: `2026-08-${String(i + 1).padStart(2, "0")}`,
        value,
        items: accounts.map(({ id, platform }, index) => ({
          key: `${platform}-${i}`,
          account_id: id,
          label: "Launch week",
          platform,
          value: index === 0 ? first : value - first,
        })),
      };
    });
  }
  const visibility = trend([
    650, 980, 840, 1220, 900, 1590, 940, 1210, 1620, 1850, 1300, 1250, 2050, 2250,
  ]);
  const engagement = trend([25, 45, 28, 54, 46, 68, 51, 82, 68, 79, 104, 85, 112, 121]);
  const summary = (series: typeof visibility) => ({
    value: series.reduce((sum, day) => sum + day.value, 0),
    measured: 2,
  });
  const missing = { value: 0, measured: 0 };
  await page.route("**/api/v1/account-features?**", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/v1/analytics?**", (route) =>
    route.fulfill({
      json: {
        accounts,
        content_total: 2,
        publication_total: 1,
        content: [],
        insights: [],
        trends: { visibility, engagement },
        summary: {
          visibility: summary(visibility),
          engagement: summary(engagement),
          followers: missing,
          views: missing,
          impressions: missing,
          reach: missing,
          published: 2,
        },
      },
    }),
  );
  await page.goto(`/analytics?workspace=${workspace.id}&from=2026-08-01&to=2026-08-14`);
  const share = page.getByRole("button", { name: "Share chart" });
  await expect(share).toBeVisible();
  await share.evaluate((button) => button.scrollIntoView({ block: "center" }));
  const download = page.waitForEvent("download");
  await record(page, async () => {
    await page.getByTestId("analytics-tile-engagement").click();
    await page.waitForTimeout(1200);
    await share.click();
    const dialog = page.getByRole("dialog", { name: "Share chart" });
    await expect(dialog.getByRole("img", { name: /Daily engagement/ })).toBeVisible();
    await page.waitForTimeout(2100);
    await dialog.getByRole("button", { name: "Download PNG" }).click();
  });
  const result = await download;
  expect(result.suggestedFilename()).toBe("openpost-engagement-2026-08-01_2026-08-14.png");
  const png = await readFile(await result.path());
  expect(png.toString("ascii", 1, 4)).toBe("PNG");
  expect(png.readUInt32BE(16)).toBe(1200);
}
