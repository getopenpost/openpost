import { formatTime } from "@/lib/format";
import type { DirectMessage } from "./api";
import type { PendingSend } from "./state";

const MINUTE = 60_000;
const TIME_GAP = 60 * MINUTE;
const GROUP_GAP = 5 * MINUTE;

export type ThreadMessage = DirectMessage | PendingSend;
export interface ThreadRow {
  key: string;
  message: ThreadMessage;
  /** A line above the message: the day when it changes, or the time after a long pause. */
  divider: string | null;
  /** The time and, for someone who cannot see the dividers, the day. */
  spokenTime: string;
  /** Continues the sender's previous message, so it sits closer. */
  grouped: boolean;
  /** The sender's last message before someone else speaks or time passes. */
  endsGroup: boolean;
  /** Only the newest own message reports delivery; problems always do. */
  newestOwn: boolean;
}

export function isOwnMessage(message: ThreadMessage) {
  return "operationId" in message || message.direction === "outbound";
}

function messageTime(message: ThreadMessage): number {
  return Date.parse(
    "operationId" in message ? message.createdAt : message.remote_created_at || message.created_at,
  );
}

function startOfDay(date: Date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

function dayLabel(date: Date, now: Date) {
  const days = Math.round((startOfDay(now) - startOfDay(date)) / (24 * 60 * MINUTE));
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return date.toLocaleDateString("en", {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: date.getFullYear() === now.getFullYear() ? undefined : "numeric",
  });
}

/** Newest first, as the inverted list draws them. */
export function threadRows(messages: readonly ThreadMessage[], now = new Date()): ThreadRow[] {
  const newestOwn = messages.findIndex(isOwnMessage);
  const rows = messages.map((message, index) => {
    const time = messageTime(message);
    const known = Number.isFinite(time);
    const older = messages[index + 1];
    const olderTime = older ? messageTime(older) : Number.NaN;
    const date = new Date(time);
    const clock = known ? formatTime(date.toISOString()) : "";
    const newDay =
      known &&
      (!Number.isFinite(olderTime) || startOfDay(date) !== startOfDay(new Date(olderTime)));
    const pause = known && time - olderTime > TIME_GAP;
    const day = known ? dayLabel(date, now) : "";
    const divider = newDay ? `${day} ${clock}` : pause ? clock : null;
    return {
      key: "operationId" in message ? message.operationId : message.id,
      message,
      divider,
      spokenTime: known ? `${day} ${clock}` : "",
      grouped:
        !divider &&
        !!older &&
        isOwnMessage(older) === isOwnMessage(message) &&
        !(time - olderTime > GROUP_GAP),
      newestOwn: index === newestOwn,
    };
  });
  return rows.map((row, index) => ({ ...row, endsGroup: !rows[index - 1]?.grouped }));
}

/** What the person is told about a message they sent. Only stored state counts as sent. */
export function deliveryStatus(message: ThreadMessage): string {
  if ("operationId" in message)
    return {
      sending: "Sending…",
      queued: "Queued",
      confirmed: "Sent",
      failed: "Not sent",
      ambiguous: "Delivery unconfirmed",
    }[message.state];
  if (message.provider_read_at) return "Read";
  return (
    {
      sent: "Sent",
      queued: "Queued",
      failed: "Not sent",
      ambiguous: "Delivery unconfirmed",
    }[message.send_status] ?? message.send_status
  );
}

const sendState = (message: ThreadMessage) =>
  "operationId" in message ? message.state : message.send_status;

export function deliveryFailed(message: ThreadMessage): boolean {
  return sendState(message) === "failed" || sendState(message) === "ambiguous";
}

export function deliverySettled(message: ThreadMessage): boolean {
  const status = deliveryStatus(message);
  return status === "Sent" || status === "Read";
}

export function deliveryError(message: ThreadMessage): string | undefined {
  return ("operationId" in message ? message.error : message.error_message) || undefined;
}

/** The network may already have a stored message it never confirmed, and only its thread can tell. */
export function canRetryMessage(message: ThreadMessage): boolean {
  return (
    deliveryFailed(message) && ("operationId" in message || message.send_status !== "ambiguous")
  );
}
