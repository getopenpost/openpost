import { expect, test } from "bun:test";
import type { Comment, Conversation } from "./api";
import { inboxSections, isWaiting, type InboxItem } from "./waiting";

const now = Date.parse("2027-01-01T12:00:00Z");

function chat(id: string, change: Partial<Conversation> = {}) {
  return {
    id,
    counterpart_name: id,
    unread_count: 1,
    last_message_direction: "inbound",
    ...change,
  } as Conversation;
}
function comment(id: string, change: Partial<Comment> = {}) {
  return { id, kind: "comment", can_reply: true, ...change } as Comment;
}
const shape = (items: InboxItem[], heldId: string | null = null, firstPage = items.length) =>
  inboxSections({ firstPage, heldId, items, now }).map(({ key, data }) => [
    key,
    ...data.map(({ id }) => id),
  ]);

test("a chat waits only while it can still be answered", () => {
  expect(isWaiting(chat("unread"), now)).toBe(true);
  expect(isWaiting(chat("read", { unread_count: 0 }), now)).toBe(false);
  expect(isWaiting(chat("flagged", { unread_count: 0, follow_up_at: "2027-01-01" }), now)).toBe(
    true,
  );
  expect(isWaiting(chat("answered", { last_message_direction: "outbound" }), now)).toBe(false);
  expect(isWaiting(chat("archived", { archived_at: "2027-01-01" }), now)).toBe(false);
  expect(
    isWaiting(chat("closed", { messaging_window_expires_at: "2027-01-01T11:59:00Z" }), now),
  ).toBe(false);
});

test("a comment waits until someone reads or answers it", () => {
  expect(isWaiting(comment("new"), now)).toBe(true);
  expect(isWaiting(comment("read", { read_at: "2027-01-01" }), now)).toBe(false);
  expect(isWaiting(comment("answered", { replied_at: "2027-01-01" }), now)).toBe(false);
  expect(isWaiting(comment("closed", { can_reply: false }), now)).toBe(false);
  expect(isWaiting(comment("ours", { is_ours: true }), now)).toBe(false);
});

test("who waits comes first and the rest keep their order", () => {
  const read = { unread_count: 0 };
  expect(shape([chat("a", read), chat("b"), chat("c"), chat("d", read)])).toEqual([
    ["focus", "b"],
    ["waiting", "c"],
    ["earlier", "a", "d"],
  ]);
  expect(shape([chat("a", read)])).toEqual([["earlier", "a"]]);
  expect(shape([])).toEqual([]);
});

test("a chat being answered keeps its place, also once it no longer waits", () => {
  expect(shape([chat("new"), chat("held")], "held")).toEqual([
    ["focus", "held"],
    ["waiting", "new"],
  ]);
  expect(
    shape([chat("held", { last_message_direction: "outbound" }), chat("next")], "held"),
  ).toEqual([
    ["focus", "held"],
    ["waiting", "next"],
  ]);
});

test("a later page never moves rows above the reader", () => {
  expect(shape([chat("a"), chat("late")], null, 1)).toEqual([
    ["focus", "a"],
    ["earlier", "late"],
  ]);
});

test("a review waits but is answered on its own screen", () => {
  expect(shape([comment("review", { kind: "review" }), comment("b")])).toEqual([
    ["focus", "b"],
    ["waiting", "review"],
  ]);
});
