import type { Today } from "@openpost/query-catalog";

import { platformLabel } from "./format";

type Publication = NonNullable<NonNullable<Today["days"]>[number]["posts"]>[number];
type Person = NonNullable<NonNullable<Today["waiting"]>["items"]>[number];
type Conversation = NonNullable<NonNullable<Today["chats"]>["items"]>[number];

const DAY = 86_400_000;
const NEEDS_SHOWN = 5;
const QUOTE_LENGTH = 32;

export type WeekDot = { date: string; state: "sent" | "today" | "planned" | "empty" };

export type Need =
  | {
      kind: "failed";
      key: string;
      publication: Publication;
      title: string;
      detail: string;
      /** The account to reconnect. Anything else is settled on the post itself. */
      reconnect?: string;
    }
  | { kind: "blocked"; key: string; publication: Publication; title: string; detail: string }
  | { kind: "reply"; key: string; person: Person }
  | { kind: "message"; key: string; conversation: Conversation };

export function postWords(publication: Publication): string {
  return (
    publication.source_text?.trim() ||
    publication.title?.trim() ||
    publication.renditions?.find(({ body }) => body?.trim())?.body ||
    "Untitled post"
  );
}

/** Whole words only, so a quote never ends in the middle of one. */
function shortWords(words: string): string {
  const line = words.replace(/\s+/g, " ");
  if (line.length <= QUOTE_LENGTH) return line;
  const cut = line.slice(0, QUOTE_LENGTH + 1);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), 12)).replace(/[\s.,;:]+$/, "")}…`;
}

const planned = ({ status }: Publication) => status === "scheduled" || status === "publishing";

function blockReason({ status, review_state: review }: Publication): string | null {
  if (status !== "draft" && status !== "scheduled") return null;
  if (review === "changes_requested") return "Changes were asked for";
  if (review && review !== "approved") return "Not approved yet";
  return status === "draft" ? "Still a draft, so it will not go out" : null;
}

/** Posts on their way or still to go out, earliest first. Ones that wait for a person are not. */
export function postsAhead(today: Today): Publication[] {
  return (today.days ?? [])
    .flatMap(({ posts }) => posts ?? [])
    .filter((post) => planned(post) && post.scheduled_at && !blockReason(post))
    .sort((a, b) => Date.parse(a.scheduled_at ?? "") - Date.parse(b.scheduled_at ?? ""));
}

export function freeTimes(today: Today, now: number): string[] {
  return (today.days ?? [])
    .flatMap((day) => day.free_times ?? [])
    .map(({ at }) => at)
    .filter((at) => Date.parse(at) > now);
}

/**
 * Seven days that end tomorrow, because the answer knows what was sent in the last week and what
 * is planned until tomorrow. Later days are left out: it does not say what they hold.
 */
export function weekDots(today: Today): { dots: WeekDot[]; sent: number; total: number } {
  const [current, next] = today.days ?? [];
  if (!current) return { dots: [], sent: 0, total: 0 };
  const daily = (today.week.sent.daily ?? []).slice(-6);
  const start = Date.parse(`${current.date}T12:00:00Z`);
  const ahead = (current.posts ?? []).filter(planned).length;
  const tomorrow = (next?.posts ?? []).filter(planned).length;
  const dots = daily.map((count, index): WeekDot => {
    const last = index === daily.length - 1;
    const date = new Date(start - (daily.length - 1 - index) * DAY).toISOString().slice(0, 10);
    if (last && (ahead > 0 || count === 0)) return { date, state: "today" };
    return { date, state: count > 0 ? "sent" : "empty" };
  });
  if (next) dots.push({ date: next.date, state: tomorrow > 0 ? "planned" : "empty" });
  const sent = daily.reduce((sum, count) => sum + count, 0);
  return { dots, sent, total: sent + ahead + tomorrow };
}

/** The change as a share of the span before, or nothing when that span has nothing to compare. */
export function changeShare(value: number, previous: number | undefined): number | null {
  return previous && previous > 0 ? value / previous - 1 : null;
}

/** "in 8 h 19 min". Past times are on their way, so they never count down below zero. */
export function timeUntil(at: string, now: number): string {
  const minutes = Math.ceil((Date.parse(at) - now) / 60_000);
  if (!(minutes > 0)) return "Due now";
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return `in ${[hours ? `${hours} h` : "", rest ? `${rest} min` : ""].filter(Boolean).join(" ")}`;
}

function failedNeed(publication: Publication, now: number): Need | null {
  const failed = (publication.renditions ?? []).filter(({ status }) => status === "failed");
  // OpenPost sends these again by itself, so nobody owes a fix.
  const settled = failed.filter(
    ({ error_retryable, error_retry_at }) =>
      !(error_retryable && error_retry_at && Date.parse(error_retry_at) > now),
  );
  if (failed.length && !settled.length) return null;
  const networks = [...new Set(settled.map(({ platform }) => platformLabel(platform)))];
  const words = `“${shortWords(postWords(publication))}”`;
  const unclear = settled.some(({ delivery }) =>
    ["ambiguous", "manual_resolution", "awaiting_user"].includes(delivery?.state ?? ""),
  );
  const title = !networks.length
    ? `${words} was not sent`
    : unclear
      ? `Check ${networks.join(" and ")} for ${words}`
      : networks.length > 2
        ? `${networks.length} networks didn’t get ${words}`
        : `${networks.join(" and ")} didn’t get ${words}`;
  const reconnect = settled.find(({ error_action }) => error_action === "reconnect");
  const message = settled.find(({ error_message }) => error_message)?.error_message;
  return {
    kind: "failed",
    key: `failed:${publication.id}`,
    publication,
    title,
    detail: unclear
      ? "The network did not confirm it"
      : reconnect
        ? "The account lost access"
        : // The first sentence says why. The post has the rest.
          (message?.split(/(?<=[.!?])\s/)[0] ?? "Open it to see why"),
    ...(reconnect ? { reconnect: reconnect.social_account_id } : {}),
  };
}

/** What only a person can settle. Failures older than a day come last, as on the web. */
export function needsYou(
  today: Today,
  canEdit: boolean,
  now: number,
): { shown: Need[]; more: "inbox" | "posts" | null } {
  const failed = canEdit
    ? (today.failed.posts ?? []).flatMap((post) => failedNeed(post, now) ?? [])
    : [];
  const recent = (need: Need) =>
    need.kind === "failed" && now - Date.parse(need.publication.updated_at) < DAY;
  const blocked = canEdit
    ? (today.days?.[0]?.posts ?? []).flatMap((publication): Need[] => {
        const detail = blockReason(publication);
        if (!detail || !(Date.parse(publication.scheduled_at ?? "") > now)) return [];
        const title = postWords(publication);
        return [{ kind: "blocked", key: `blocked:${publication.id}`, publication, title, detail }];
      })
    : [];
  const people = (today.waiting?.items ?? []).map((person): Need => ({
    kind: "reply",
    key: `reply:${person.id}`,
    person,
  }));
  const chats = (today.chats?.items ?? []).map((conversation): Need => ({
    kind: "message",
    key: `message:${conversation.id}`,
    conversation,
  }));
  const all = [
    ...failed.filter(recent),
    ...blocked,
    ...people,
    ...chats,
    ...failed.filter((need) => !recent(need)),
  ];
  const shown = all.slice(0, NEEDS_SHOWN);
  const count = (kind: Need["kind"]) => shown.filter((need) => need.kind === kind).length;
  const hiddenPeople =
    (today.waiting?.total ?? 0) + (today.chats?.total ?? 0) > count("reply") + count("message");
  const hiddenPosts =
    all.slice(NEEDS_SHOWN).some(({ kind }) => kind === "failed" || kind === "blocked") ||
    (canEdit && today.failed.total > (today.failed.posts?.length ?? 0));
  return { shown, more: hiddenPeople ? "inbox" : hiddenPosts ? "posts" : null };
}
