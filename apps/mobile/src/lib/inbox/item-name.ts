import { platformLabel } from "@/lib/format";
import { isChat, type InboxItem } from "./waiting";

/** What to call the person who wrote, also when their network does not say who they are. */
export function itemName(item: InboxItem): string {
  if (isChat(item)) return item.counterpart_name || item.counterpart_handle || nameless(item);
  return item.subject?.review?.anonymous
    ? "Anonymous reviewer"
    : item.author_name || item.author_handle || nameless(item);
}

const nameless = ({ platform }: { platform: string }) =>
  platform === "linkedin" ? "LinkedIn member" : `Someone on ${platformLabel(platform)}`;
