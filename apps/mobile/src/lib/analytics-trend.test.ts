import { describe, expect, test } from "bun:test";

import {
  accountTotals,
  chartPoints,
  chartScale,
  chartStep,
  daysBefore,
  labelIndexes,
  shiftDay,
  standoutDay,
} from "./analytics-trend";

const item = (account_id: string, platform: string, value: number) => ({
  account_id,
  key: account_id,
  label: account_id,
  platform,
  value,
});
const point = (date: string, value: number, items = [item("a", "x", value)]) => ({
  date,
  value,
  items,
});

describe("analytics trend", () => {
  test("days without a reading keep their place on the line", () => {
    const points = [point("2026-12-30", 5), point("2027-01-01", 7)];
    expect(chartPoints(points, 1).map(({ value }) => value)).toEqual([5, 0, 7]);
  });

  test("a year becomes whole weeks that end on the last day", () => {
    const points = Array.from({ length: 365 }, (_, day) => point(shiftDay("2026-01-02", day), 1));
    const weeks = chartPoints(points, chartStep(points.length));
    expect(weeks).toHaveLength(52);
    expect(weeks.every(({ value }) => value === 7)).toBe(true);
    expect(weeks.at(-1)?.date).toBe("2026-12-26");
  });

  test("the scale holds losses and never collapses", () => {
    expect(chartScale([1870, 640])).toEqual({ min: 0, max: 2000 });
    expect(chartScale([-12, 30])).toEqual({ min: -12, max: 30 });
    expect(chartScale([2249])).toEqual({ min: 0, max: 2400 });
    expect(chartScale([1])).toEqual({ min: 0, max: 2 });
    expect(chartScale([-3, -1])).toEqual({ min: -4, max: 0 });
    expect(chartScale([0, 0])).toEqual({ min: 0, max: 2 });
  });

  test("dates under the chart include both ends once", () => {
    expect(labelIndexes(8, 8)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(labelIndexes(30, 4)).toEqual([0, 10, 19, 29]);
    expect(labelIndexes(1, 4)).toEqual([0]);
    expect(labelIndexes(0, 4)).toEqual([]);
  });

  test("only a clear best day is called out, with a network behind most of it", () => {
    const quiet = ["2026-12-28", "2026-12-29", "2026-12-30"].map((date) => point(date, 100));
    const best = point("2026-12-31", 300, [item("a", "x", 200), item("b", "bluesky", 100)]);
    expect(standoutDay([...quiet, best])).toEqual({
      date: "2026-12-31",
      value: 300,
      platform: "x",
    });
    expect(standoutDay([...quiet, point("2026-12-31", 110)])).toBeNull();
    expect(standoutDay([...quiet, best, point("2027-01-01", 300)])).toBeNull();
    expect(standoutDay([best])).toBeNull();
  });

  test("the period before has the same length, and all time has none", () => {
    const week = {
      range_days: 7,
      range_start: "2026-12-25T17:02:17Z",
      range_end: "2027-01-01T17:02:17Z",
    };
    const preset = { from: "", to: "" };
    expect(daysBefore(preset, week)).toEqual({ from: "2026-12-18", to: "2026-12-25", days: 7 });
    // The server reports a picked range and all time with zero days.
    const unknown = { ...week, range_days: 0 };
    expect(daysBefore({ from: "2026-12-10", to: "2026-12-20" }, unknown)).toEqual({
      from: "2026-11-29",
      to: "2026-12-09",
      days: 11,
    });
    expect(daysBefore(preset, unknown)).toBeUndefined();
  });

  test("account bars add up across days", () => {
    const totals = accountTotals([
      point("2026-12-30", 30, [item("a", "x", 10), item("b", "x", 20)]),
      point("2026-12-31", 5, [item("a", "x", 5)]),
    ]);
    expect([...totals]).toEqual([
      ["a", 15],
      ["b", 20],
    ]);
  });
});
