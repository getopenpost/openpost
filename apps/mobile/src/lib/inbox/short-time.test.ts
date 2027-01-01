import { expect, test } from "bun:test";
import { shortTime } from "./short-time";

test("list times stay short and never show an invalid date", () => {
  const now = new Date(2026, 9, 24, 12, 0).getTime();
  const at = (day: number, hour: number, minute = 0) =>
    shortTime(new Date(2026, 9, day, hour, minute).toISOString(), now);
  expect([at(24, 12), at(24, 11, 55), at(24, 11), at(24, 0)]).toEqual([
    "Now",
    "5 min",
    "1 h",
    "12 h",
  ]);
  // Calendar days, so last night is yesterday even a few hours later.
  expect([at(23, 23, 30), at(22, 9), at(18, 9), at(17, 9)]).toEqual([
    "Yesterday",
    "Thu",
    "Sun",
    "Oct 17",
  ]);
  expect(shortTime(new Date(2025, 9, 1, 9).toISOString(), now)).toBe("Oct 1, 2025");
  expect(shortTime(undefined, now)).toBe("");
});
