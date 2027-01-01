import type { AnalyticsOverview } from "@openpost/query-catalog";

type Trends = AnalyticsOverview["trends"];
export type TrendMetric = "visibility" | "engagement" | "followers";
type Point = NonNullable<Trends[TrendMetric]>[number];
export type ChartPoint = { date: string; value: number };

const DAY = 86_400_000;
const dayTime = (date: string) => Date.parse(`${date}T12:00:00Z`);
const dayOf = (time: number) => new Date(time).toISOString().slice(0, 10);
export const shiftDay = (date: string, days: number) => dayOf(dayTime(date) + days * DAY);

/**
 * At most about sixty points, so a year is one quiet line. Longer steps count back from the last
 * day, and a first step with missing days is left out because it would read as a fall.
 */
export function chartStep(days: number): number {
  if (days <= 92) return 1;
  return days <= 420 ? 7 : 28;
}

export function chartPoints(
  points: readonly ChartPoint[],
  step: number,
  from?: string,
  to?: string,
): ChartPoint[] {
  const first = from ?? points[0]?.date;
  const last = to ?? points.at(-1)?.date;
  if (!first || !last) return [];
  const values = new Map(points.map(({ date, value }) => [date, value]));
  const result: ChartPoint[] = [];
  for (let end = dayTime(last); end >= dayTime(first); end -= step * DAY) {
    const start = end - (step - 1) * DAY;
    if (start < dayTime(first) && result.length) break;
    let sum = 0;
    for (let time = start; time <= end; time += DAY) sum += values.get(dayOf(time)) ?? 0;
    result.push({ date: dayOf(start), value: sum });
  }
  return result.reverse();
}

/** Round limits around the values, always with zero between them or at one end. */
export function chartScale(values: readonly number[]): { min: number; max: number } {
  const round = (value: number) => {
    if (value <= 0) return 0;
    const unit = 10 ** Math.floor(Math.log10(value));
    // Half of the limit is written beside the chart too, so it stays a whole number.
    const step = [1, 1.2, 1.6, 2, 2.4, 3, 4, 5, 6, 8, 10].find(
      (candidate) => candidate * unit >= value && Number.isInteger((candidate * unit) / 2),
    );
    return Math.round((step ?? 10) * unit);
  };
  const max = round(Math.max(0, ...values));
  const min = -round(-Math.min(0, ...values));
  return { min: min === 0 ? 0 : min, max: max || (min ? 0 : 2) };
}

/** Evenly spread places for the dates under the chart, with both ends. */
export function labelIndexes(count: number, room: number): number[] {
  const shown = Math.min(count, Math.max(2, room));
  if (count <= 1) return count ? [0] : [];
  return [
    ...new Set(
      Array.from({ length: shown }, (_, index) => Math.round((index * (count - 1)) / (shown - 1))),
    ),
  ];
}

/**
 * The day that clearly stood out, and the network behind most of it. Nothing when the days were
 * alike, when there are too few to compare, or when two days tie.
 */
export function standoutDay(
  points: readonly Point[],
): { date: string; value: number; platform?: string } | null {
  if (points.length < 4) return null;
  const ranked = [...points].sort((a, b) => b.value - a.value);
  const [best, second] = ranked;
  const average = points.reduce((sum, { value }) => sum + value, 0) / points.length;
  if (best.value <= 0 || best.value === second.value || best.value < average * 1.3) return null;
  const platforms = new Map<string, number>();
  for (const { platform, value } of best.items ?? [])
    platforms.set(platform, (platforms.get(platform) ?? 0) + value);
  const top = [...platforms].sort((a, b) => b[1] - a[1])[0];
  return {
    date: best.date,
    value: best.value,
    ...(platforms.size > 1 && top[1] > best.value / 2 ? { platform: top[0] } : {}),
  };
}

/** What each account added in the period, so the bars add up to the number above them. */
export function accountTotals(points: readonly Point[]): Map<string, number> {
  const totals = new Map<string, number>();
  for (const { items } of points)
    for (const { account_id, value } of items ?? [])
      if (account_id) totals.set(account_id, (totals.get(account_id) ?? 0) + value);
  return totals;
}

/**
 * The days just before a period of the same length. A picked range is whole days. A preset ends
 * now, so it touches one day more than its length, and its earlier days overlap it by that one.
 */
export function daysBefore(
  range: { from: string; to: string },
  overview: Pick<AnalyticsOverview, "range_days" | "range_start" | "range_end"> | undefined,
): { from: string; to: string; days: number } | undefined {
  const picked = Boolean(range.from && range.to);
  const from = picked ? range.from : overview?.range_start?.slice(0, 10);
  const to = picked ? range.to : overview?.range_end?.slice(0, 10);
  const days = picked
    ? (dayTime(range.to) - dayTime(range.from)) / DAY + 1
    : (overview?.range_days ?? 0);
  // All time has nothing before it.
  if (!from || !to || days <= 0) return undefined;
  return { from: shiftDay(from, -days), to: shiftDay(to, -days), days };
}
