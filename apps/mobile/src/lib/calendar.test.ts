import { describe, expect, it } from "bun:test";

import {
  addDays,
  agenda,
  calendarWeeks,
  postsByDay,
  shiftCalendarMonth,
  weekNumber,
  weekOf,
} from "./calendar";

describe("calendarWeeks", () => {
  it("keeps every month in exact seven-day rows", () => {
    const weeks = calendarWeeks(new Date(2026, 7, 1));

    expect(weeks).toHaveLength(6);
    expect(weeks.every((week) => week.length === 7)).toBe(true);
    expect(weeks[0].map((date) => date?.getDate() ?? null)).toEqual([
      null,
      null,
      null,
      null,
      null,
      null,
      1,
    ]);
    expect(weeks[5].map((date) => date?.getDate() ?? null)).toEqual([
      30,
      31,
      null,
      null,
      null,
      null,
      null,
    ]);
  });
});

it("preserves the selected day when moving between months, clamping only when needed", () => {
  for (const [year, month, day, delta, expected] of [
    [2026, 0, 31, 1, [2026, 1, 28]],
    [2024, 0, 31, 1, [2024, 1, 29]],
    [2026, 11, 15, 1, [2027, 0, 15]],
    [2026, 0, 15, -1, [2025, 11, 15]],
  ] as const) {
    const result = shiftCalendarMonth(new Date(year, month, day), delta);
    expect([result.getFullYear(), result.getMonth(), result.getDate()]).toEqual([...expected]);
  }
});

it("starts a month on the workspace's first day of the week", () => {
  // 1 January 2027 is a Friday.
  const [first] = calendarWeeks(new Date(2027, 0, 1), 1);
  expect(first.map((date) => date?.getDate() ?? null)).toEqual([null, null, null, null, 1, 2, 3]);
});

describe("weeks", () => {
  it("holds the chosen day and begins on the workspace's first day", () => {
    expect(weekOf("2027-01-01", 1)).toEqual([
      "2026-12-28",
      "2026-12-29",
      "2026-12-30",
      "2026-12-31",
      "2027-01-01",
      "2027-01-02",
      "2027-01-03",
    ]);
    expect(weekOf("2027-01-03", 0)[0]).toBe("2027-01-03");
  });

  it("gives every day of a week one number and the next week the next", () => {
    for (const weekStart of [0, 1, 6]) {
      const week = weekOf("2027-01-01", weekStart);
      const numbers = new Set(week.map((day) => weekNumber(day, weekStart)));
      expect([...numbers]).toHaveLength(1);
      expect(weekNumber(addDays(week[6], 1), weekStart)).toBe([...numbers][0] + 1);
    }
  });
});

describe("agenda", () => {
  const at = (day: number, hour: number) => new Date(2027, 0, day, hour).toISOString();
  const post = (id: string, status: string, scheduled_at: string) => ({ id, status, scheduled_at });
  const base = { canPlan: true, days: 3, free: [], loaded: () => true, today: "2027-01-02" };

  it("keeps a failed post on the day it was meant for", () => {
    const days = postsByDay([post("a", "failed", at(2, 9)), post("b", "ready", at(2, 9))]);
    expect(days.get("2027-01-02")?.map((entry) => entry.post.id)).toEqual(["a"]);
  });

  it("puts free times between the posts of the chosen day only", () => {
    const posts = postsByDay([
      post("late", "scheduled", at(2, 18)),
      post("early", "scheduled", at(2, 9)),
      post("next", "scheduled", at(3, 9)),
    ]);
    const sections = agenda({
      ...base,
      day: "2027-01-02",
      free: [{ at: at(2, 12) }, { at: at(3, 12) }],
      posts,
    });
    expect(sections.map(({ key, data }) => [key, data.map(({ kind }) => kind)])).toEqual([
      ["2027-01-02", ["post", "free", "post"]],
      ["2027-01-03", ["post"]],
      ["2027-01-04", ["plan"]],
    ]);
  });

  it("never offers to plan a past day, a day not read yet, or without permission", () => {
    const kinds = (options: Partial<Parameters<typeof agenda>[0]>) =>
      agenda({ ...base, day: "2027-01-01", posts: new Map(), ...options }).map(({ key, data }) => [
        key,
        data.map(({ kind }) => kind),
      ]);
    expect(kinds({})).toEqual([
      ["2027-01-01", ["nothing"]],
      ["2027-01-02", ["plan"]],
      ["2027-01-03", ["plan"]],
    ]);
    expect(kinds({ loaded: () => false })).toEqual([["2027-01-01", []]]);
    expect(kinds({ canPlan: false })).toEqual([["2027-01-01", ["nothing"]]]);
  });
});
