import { readMentionMetadata, type PostTextValue } from "@openpost/platform-text/mentions";
import type { TrackedLink, TrackedLinkLibrary } from "@openpost/query-catalog";
import type { Publication } from "./query-cache";
import type { RenditionTextEdits } from "./publication-renditions";

/**
 * One account's tracked URL as stored in canonical segment `settings.tracked_links`.
 * `start` and `end` are UTF-8 byte offsets in the text that account publishes,
 * before substitution. The authored text always keeps `url`.
 */
export type TrackedLinkChoice = {
  account_id: string;
  link_id: string;
  url: string;
  short_url: string;
  start: number;
  end: number;
};

/** A choice with the text its offsets were measured in, so later edits can move it. */
export type AnchoredLink = TrackedLinkChoice & {
  /** Null when this app cannot tell which part of the output the account's text covers. */
  body: string | null;
};

export type LinkTextDraft = {
  snapshot: Pick<Publication, "source_text" | "segments" | "renditions">;
  body: string;
  canonicalTextEdits: Readonly<Record<string, PostTextValue>>;
  renditionTextEdits: Readonly<Record<string, RenditionTextEdits>>;
  annotatedRenditionEdits: Readonly<Record<string, Readonly<Record<string, PostTextValue>>>>;
};

type TrackedLinkDraft = LinkTextDraft & {
  trackedLinks: Readonly<Record<string, readonly AnchoredLink[]>>;
};

type LinkRange = { url: string; start: number; end: number };

const encoder = new TextEncoder();
const byteLength = (value: string) => encoder.encode(value).length;

function isChoice(value: unknown): value is TrackedLinkChoice {
  if (!value || typeof value !== "object") return false;
  const link = value as Record<string, unknown>;
  return (
    [link.account_id, link.link_id, link.url, link.short_url].every(
      (field) => typeof field === "string" && field !== "",
    ) &&
    Number.isSafeInteger(link.start) &&
    Number.isSafeInteger(link.end) &&
    Number(link.start) >= 0 &&
    Number(link.end) > Number(link.start)
  );
}

export function readTrackedLinks(
  settings: Readonly<Record<string, unknown>> | null | undefined,
): TrackedLinkChoice[] {
  const links = settings?.tracked_links;
  if (!Array.isArray(links)) return [];
  return links.filter(isChoice).map(({ account_id, link_id, url, short_url, start, end }) => ({
    account_id,
    link_id,
    url,
    short_url,
    start,
    end,
  }));
}

// ASCII, Arabic (، ؛ ؟ ۔) and CJK full-width sentence punctuation, matching
// the web composer and the server.
const TRAILING_PUNCTUATION = ".,;:!?]}،؛؟۔。、，．！？；：";

function trimTrailingPunctuation(value: string): string {
  let url = value;
  while (url) {
    const last = url.slice(-1);
    const unmatchedBracket = last === ")" && url.split(")").length > url.split("(").length;
    if (!TRAILING_PUNCTUATION.includes(last) && !unmatchedBracket) break;
    url = url.slice(0, -1);
  }
  return url;
}

/** Every HTTP(S) URL in the text with its UTF-8 byte range, matching the web composer. */
export function linkRanges(body: string): LinkRange[] {
  return [...body.matchAll(/https?:\/\/[^\s<>"']+/giu)].flatMap((match) => {
    const url = trimTrailingPunctuation(match[0]);
    if (!URL.canParse(url) || !new URL(url).hostname) return [];
    const start = byteLength(body.slice(0, match.index));
    return [{ url, start, end: start + byteLength(url) }];
  });
}

/** Follows one URL through an edit. Returns undefined when the edit touched it. */
function remapLinkRange<T extends LinkRange>(
  before: string,
  after: string,
  range: T,
): T | undefined {
  const old = linkRanges(before).filter(({ url }) => url === range.url);
  const index = old.findIndex(({ start, end }) => start === range.start && end === range.end);
  if (index < 0) return undefined;
  if (before === after) return range;
  const next = linkRanges(after).filter(({ url }) => url === range.url);
  if (next.length === old.length)
    return { ...range, start: next[index].start, end: next[index].end };

  const a = encoder.encode(before);
  const b = encoder.encode(after);
  const shortest = Math.min(a.length, b.length);
  let prefix = 0;
  while (prefix < shortest && a[prefix] === b[prefix]) prefix += 1;
  let suffix = 0;
  while (suffix < shortest - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix])
    suffix += 1;
  const shift =
    range.end <= prefix ? 0 : range.start >= a.length - suffix ? b.length - a.length : undefined;
  if (shift === undefined) return undefined;
  const moved = next.find(({ start }) => start === range.start + shift);
  return moved && { ...range, start: moved.start, end: moved.end };
}

/** Canonical sources by the key the composer uses for their edits. */
export function linkSources(snapshot: LinkTextDraft["snapshot"]) {
  return snapshot.segments?.length
    ? snapshot.segments.map((segment) => ({
        key: segment.id,
        body: segment.body,
        settings: segment.settings,
      }))
    : [{ key: "first", body: snapshot.source_text, settings: undefined }];
}

/** The text one account publishes for one canonical source, with unsaved edits applied. */
function accountSourceText(
  draft: LinkTextDraft,
  accountId: string,
  index: number,
): PostTextValue | null {
  const source = linkSources(draft.snapshot)[index];
  if (!source) return null;
  const rendition = draft.snapshot.renditions?.find((item) => item.social_account_id === accountId);
  const edit = (key: string): PostTextValue | undefined => {
    const annotated = draft.annotatedRenditionEdits[accountId]?.[key];
    const body = draft.renditionTextEdits[accountId]?.[key];
    return annotated ?? (body === undefined ? undefined : { body });
  };
  const own = (body: string, metadata: unknown): PostTextValue => ({
    body,
    mentions: readMentionMetadata(body, metadata)?.spans,
  });
  const canonical = (): PostTextValue => {
    const edited =
      draft.canonicalTextEdits[source.key] ??
      (index === 0 ? draft.canonicalTextEdits.first : undefined);
    if (edited) return edited;
    return own(index === 0 ? draft.body : source.body, source.settings?.mentions);
  };

  const joined = rendition?.segments?.find((segment) => segment.source_overrides?.length);
  if (joined) {
    const edited = edit(`source:${source.key}`);
    if (edited) return edited;
    const override = joined.source_overrides?.find(
      (item) => item.publication_segment_id === source.key,
    );
    return override?.body_override == null
      ? canonical()
      : own(override.body_override, override.mentions);
  }
  if (rendition?.segments?.length) {
    const combined = rendition.segments.length === 1 && (draft.snapshot.segments?.length ?? 0) > 1;
    const segment = combined
      ? rendition.segments[0]
      : rendition.segments.find((item) => item.publication_segment_id === source.key);
    if (!segment) return null;
    const edited = edit(`segment:${segment.position}`);
    // One authored text covers the whole thread, so it has no single source.
    if (combined) return edited || segment.body_override != null ? null : canonical();
    if (edited) return edited;
    return segment.body_override == null
      ? canonical()
      : own(segment.body_override, segment.settings?.mentions);
  }
  return edit(`source:${source.key}`) ?? (index === 0 ? edit("body") : undefined) ?? canonical();
}

/** Reads saved choices before any edit, keeping the text each one was measured in. */
export function anchoredTrackedLinks(
  snapshot: LinkTextDraft["snapshot"],
): Record<string, AnchoredLink[]> {
  const sources = linkSources(snapshot);
  const saved: LinkTextDraft = {
    snapshot,
    body: sources[0].body,
    canonicalTextEdits: {},
    renditionTextEdits: {},
    annotatedRenditionEdits: {},
  };
  return Object.fromEntries(
    sources.flatMap((source, index) => {
      const links = readTrackedLinks(source.settings).map((link) => ({
        ...link,
        body: accountSourceText(saved, link.account_id, index)?.body ?? null,
      }));
      return links.length ? [[source.key, links]] : [];
    }),
  );
}

export function anchoredLinksForSource(draft: TrackedLinkDraft, key: string, index: number) {
  return draft.trackedLinks[key] ?? (index === 0 ? draft.trackedLinks.first : undefined) ?? [];
}

const overlapsMention = (range: LinkRange, value: PostTextValue) =>
  Boolean(value.mentions?.some((span) => span.start < range.end && span.end > range.start));

/** Choices at their current positions, for the selected accounts only. */
function currentTrackedLinks(
  draft: TrackedLinkDraft,
  key: string,
  index: number,
  accountIds: readonly string[],
): AnchoredLink[] {
  return anchoredLinksForSource(draft, key, index).flatMap((link) => {
    if (!accountIds.includes(link.account_id)) return [];
    const text = accountSourceText(draft, link.account_id, index);
    if (link.body === null || !text) return link.body === null && !text ? link : [];
    const moved = remapLinkRange(link.body, text.body, link);
    return moved && !overlapsMention(moved, text) ? { ...moved, body: text.body } : [];
  });
}

/** What a save writes, by canonical source. */
export function trackedLinksForSave(
  draft: TrackedLinkDraft,
  accountIds: readonly string[],
): Record<string, TrackedLinkChoice[]> {
  return Object.fromEntries(
    linkSources(draft.snapshot).map((source, index) => [
      source.key,
      currentTrackedLinks(draft, source.key, index, accountIds).map(
        ({ body: _body, ...link }) => link,
      ),
    ]),
  );
}

export type LinkEligibility = "ready" | "quiet" | "managed" | "blocked";

export type LinkRow = {
  key: string;
  sourceKey: string;
  url: string;
  eligibility: LinkEligibility;
  accounts: { accountId: string; start: number; end: number; body: string; link?: AnchoredLink }[];
};

/** URLs people can track, with the accounts that publish each one. */
export function trackableLinks(
  draft: TrackedLinkDraft,
  accountIds: readonly string[],
  managedHosts: readonly string[] = [],
): LinkRow[] {
  return linkSources(draft.snapshot).flatMap((source, index) => {
    const rows = new Map<string, LinkRow>();
    const tracked = currentTrackedLinks(draft, source.key, index, accountIds);
    for (const accountId of accountIds) {
      const text = accountSourceText(draft, accountId, index);
      if (!text) continue;
      const seen = new Map<string, number>();
      for (const range of linkRanges(text.body)) {
        const copy = seen.get(range.url) ?? 0;
        seen.set(range.url, copy + 1);
        if (overlapsMention(range, text)) continue;
        const key = `${source.key}:${copy}:${range.url}`;
        const row = rows.get(key) ?? {
          key,
          sourceKey: source.key,
          url: range.url,
          eligibility: linkEligibility(range.url, managedHosts),
          accounts: [],
        };
        row.accounts.push({
          accountId,
          start: range.start,
          end: range.end,
          body: text.body,
          link: tracked.find((link) => link.account_id === accountId && link.start === range.start),
        });
        rows.set(key, row);
      }
    }
    return [...rows.values()];
  });
}

/** Replaces tracked URLs with their short form, moving mentions along. */
export function projectTrackedLinks<
  T extends { content: string; mentions?: PostTextValue["mentions"] },
>(segment: T, links: readonly TrackedLinkChoice[]): T {
  const ranges = linkRanges(segment.content);
  const applied = ranges.flatMap(
    (range) =>
      links.find(
        (link) => link.url === range.url && link.start === range.start && link.end === range.end,
      ) ?? [],
  );
  if (!applied.length) return segment;
  const bytes = encoder.encode(segment.content);
  const decoder = new TextDecoder();
  let content = "";
  let position = 0;
  for (const link of applied) {
    content += decoder.decode(bytes.subarray(position, link.start)) + link.short_url;
    position = link.end;
  }
  content += decoder.decode(bytes.subarray(position));
  if (!segment.mentions) return { ...segment, content };
  return {
    ...segment,
    content,
    mentions: segment.mentions.map((span) => {
      const shift = applied
        .filter((link) => link.end <= span.start)
        .reduce((sum, link) => sum + byteLength(link.short_url) - (link.end - link.start), 0);
      return { ...span, start: span.start + shift, end: span.end + shift };
    }),
  };
}

const SECRET_PARAMETER =
  /^(x-amz-.+|x-goog-.+|signature|sig|hmac|token|.*[-_]token|key-pair-id|policy|api[-_]?key|key|auth|code|password|secret|jwt|session|invite)$/i;
const PRIVATE_HOST =
  /^(localhost|.*\.(localhost|local|internal|lan|home|corp|test)|0\..*|10\..*|127\..*|169\.254\..*|192\.168\..*|172\.(1[6-9]|2\d|3[01])\..*|\[.*)$/i;
const INDIRECT_HOSTS = new Set(
  "discord.gg chat.whatsapp.com t.me bit.ly buff.ly cutt.ly dub.sh goo.gl is.gd lnkd.in ow.ly rb.gy rebrand.ly short.io t.co t.ly tinyurl.com".split(
    " ",
  ),
);

/** `quiet` links can be tracked on request but are never selected for someone. */
export function linkEligibility(url: string, managedHosts: readonly string[]): LinkEligibility {
  const parsed = URL.canParse(url) ? new URL(url) : undefined;
  if (!parsed || !["http:", "https:"].includes(parsed.protocol)) return "blocked";
  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (managedHosts.includes(host)) return "managed";
  if (parsed.username || parsed.password || !host.includes(".") || PRIVATE_HOST.test(host))
    return "blocked";
  if (
    INDIRECT_HOSTS.has(host.replace(/^www\./, "")) ||
    /\/(invite|reset|unsubscribe)(\/|$)/i.test(parsed.pathname) ||
    [...parsed.searchParams.keys()].some((name) => SECRET_PARAMETER.test(name))
  )
    return "quiet";
  return "ready";
}

/** Hostnames a new link can use, default first. */
export function linkDomains(
  library: Pick<TrackedLinkLibrary, "domains" | "default_domain"> | undefined,
): string[] {
  if (!library) return [];
  const active = library.domains
    .filter(({ status }) => status === "active")
    .map(({ hostname }) => hostname);
  const fallback = library.default_domain;
  // The managed host comes from server configuration and may have no domain row.
  const usable = fallback && !library.domains.some(({ hostname }) => hostname === fallback);
  if (usable || active.includes(fallback))
    return [fallback, ...active.filter((hostname) => hostname !== fallback)];
  return active;
}

export function managedLinkHosts(
  library: Pick<TrackedLinkLibrary, "domains" | "default_domain"> | undefined,
): string[] {
  if (!library) return [];
  return [...library.domains.map(({ hostname }) => hostname), library.default_domain].filter(
    Boolean,
  );
}

/** Links left this month, or undefined when the plan does not limit them. */
export function linksRemaining(
  library: Pick<TrackedLinkLibrary, "used" | "limit"> | undefined,
): number | undefined {
  return library && library.limit > 0 ? Math.max(0, library.limit - library.used) : undefined;
}

export const shortLinkLabel = (url: string) => url.replace(/^https?:\/\//, "");

/** What visitors get now. Archived links still redirect until they expire. */
export function linkState(
  link: Pick<TrackedLink, "status" | "expires_at">,
): TrackedLink["status"] | "expired" {
  if (link.status === "paused") return "paused";
  return link.expires_at && Date.parse(link.expires_at) <= Date.now() ? "expired" : link.status;
}
