import type { Comment, Conversation } from "./api";

export type InboxItem = Conversation | Comment;

export function isChat(item: InboxItem): item is Conversation {
  return "counterpart_name" in item;
}

/** The server's own rule for who waits for an answer, read from the stored fields of a list row. */
export function isWaiting(item: InboxItem, now: number): boolean {
  if (item.archived_at) return false;
  if (!isChat(item))
    return (
      item.can_reply &&
      !item.is_ours &&
      !item.hidden &&
      !item.deleted_at &&
      !item.replied_at &&
      !item.triage?.suspected_spam &&
      (!item.read_at || !!item.follow_up_at)
    );
  const windowEnd = Date.parse(item.messaging_window_expires_at ?? "");
  return (
    (item.unread_count > 0 || !!item.follow_up_at) &&
    !(windowEnd <= now) &&
    (item.last_message_direction
      ? item.last_message_direction === "inbound"
      : item.unread_count > 0)
  );
}

/** A review has its own limits and moderation, so it is answered on its own screen. */
function answersInPlace(item: InboxItem) {
  return isChat(item) || item.kind !== "review";
}

export type InboxSectionKey = "focus" | "waiting" | "earlier";
export interface InboxSection {
  key: InboxSectionKey;
  data: InboxItem[];
}

/**
 * Who waits comes first, and the first of them gets the reply field. Only the first page is sorted
 * this way: pages loaded while scrolling join the end, so nothing moves above the reader.
 */
export function inboxSections({
  firstPage,
  heldId,
  items,
  now,
}: {
  firstPage: number;
  /** Someone is answering this one, so new arrivals must not take its place. */
  heldId: string | null;
  items: readonly InboxItem[];
  now: number;
}): InboxSection[] {
  const waiting = items.slice(0, firstPage).filter((item) => isWaiting(item, now));
  const held = heldId ? items.find((item) => item.id === heldId && !item.archived_at) : undefined;
  const focus =
    held ??
    waiting.find((item) => item.follow_up_at && answersInPlace(item)) ??
    waiting.find(answersInPlace);
  const first = new Set(waiting.map(({ id }) => id));
  if (focus) first.add(focus.id);
  const sections: InboxSection[] = [
    { key: "focus", data: focus ? [focus] : [] },
    { key: "waiting", data: waiting.filter((item) => item !== focus) },
    { key: "earlier", data: items.filter(({ id }) => !first.has(id)) },
  ];
  return sections.filter(({ data }) => data.length);
}
