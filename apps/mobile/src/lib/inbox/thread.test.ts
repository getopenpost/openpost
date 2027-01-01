import { expect, test } from "bun:test";
import type { PendingSend } from "./state";
import { threadRows } from "./thread";

function sent(operationId: string, date: Date): PendingSend {
  return { operationId, body: operationId, createdAt: date.toISOString(), state: "queued" };
}
const now = new Date(2026, 9, 24, 18, 0);

test("messages on one day share one divider until a long pause", () => {
  const rows = threadRows(
    [
      sent("after pause", new Date(2026, 9, 24, 12, 0)),
      sent("same minute", new Date(2026, 9, 24, 10, 1)),
      sent("first today", new Date(2026, 9, 24, 10, 0)),
      sent("yesterday", new Date(2026, 9, 23, 23, 59)),
      sent("last year", new Date(2025, 11, 31, 9, 0)),
    ],
    now,
  );
  expect(rows.map((row) => row.divider)).toEqual([
    "12:00 PM",
    null,
    "Today 10:00 AM",
    "Yesterday 11:59 PM",
    "Wed, Dec 31, 2025 9:00 AM",
  ]);
  expect(rows.map((row) => row.grouped)).toEqual([false, true, false, false, false]);
  expect(rows.map((row) => row.endsGroup)).toEqual([true, true, false, true, true]);
  expect(rows.map((row) => row.newestOwn)).toEqual([true, false, false, false, false]);
});
