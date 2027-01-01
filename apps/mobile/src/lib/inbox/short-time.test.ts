import { expect, test } from "bun:test";
import { shortTime } from "./short-time";

test("list times stay short and never show an invalid date", () => {
  const now = new Date(2026, 9, 24, 12, 0).getTime();
  const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
  expect([0, 5, 59, 60, 23 * 60, 24 * 60, 6 * 24 * 60].map((m) => shortTime(ago(m), now))).toEqual([
    "now",
    "5m",
    "59m",
    "1h",
    "23h",
    "1d",
    "6d",
  ]);
  expect(shortTime(new Date(2026, 9, 1, 9).toISOString(), now)).toBe("Oct 1");
  expect(shortTime(new Date(2025, 9, 1, 9).toISOString(), now)).toBe("Oct 1, 2025");
  expect(shortTime(undefined, now)).toBe("");
});
