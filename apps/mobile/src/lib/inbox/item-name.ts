import { isChat, type InboxItem } from "./waiting";

export function itemName(item: InboxItem): string {
  if (isChat(item)) return item.counterpart_name || item.counterpart_handle || "Chat";
  return item.subject?.review?.anonymous
    ? "Anonymous reviewer"
    : item.author_name || item.author_handle || "Unknown author";
}
