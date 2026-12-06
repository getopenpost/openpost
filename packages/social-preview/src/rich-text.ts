import type { PreviewPlatformKey } from "./model";

export type RichTextKind = "text" | "url" | "hashtag" | "mention" | "cashtag";

export interface RichTextToken {
  kind: RichTextKind;
  /** The source characters, unchanged. */
  text: string;
  /** What the network displays for this token, when it differs from the source. */
  display?: string;
  /** Offsets into the source text. */
  start: number;
  end: number;
}

type UrlDisplay = "full" | "x" | "mastodon";
type MentionStyle = "x" | "fediverse" | "bluesky" | "meta" | "telegram" | "youtube";

interface RichTextRules {
  /** How a linked URL is displayed; absent means the network leaves URLs as plain text. */
  url?: UrlDisplay;
  /** "first" links only the first tag, as Threads turns one tag into the post's topic. */
  hashtag?: "all" | "first";
  mention?: MentionStyle;
  cashtag?: boolean;
}

// Entities each network highlights in post text. LinkedIn and Facebook only
// link mentions chosen from their own pickers, so a typed "@name" stays text.
const rules: Record<PreviewPlatformKey, RichTextRules> = {
  x: { url: "x", hashtag: "all", mention: "x", cashtag: true },
  mastodon: { url: "mastodon", hashtag: "all", mention: "fediverse" },
  pixelfed: { url: "mastodon", hashtag: "all", mention: "fediverse" },
  peertube: { url: "full" },
  lemmy: { url: "full" },
  piefed: { url: "full" },
  bluesky: { url: "full", hashtag: "all", mention: "bluesky" },
  devnull: { url: "full", hashtag: "all", mention: "x" },
  linkedin: { url: "full", hashtag: "all" },
  threads: { url: "full", hashtag: "first", mention: "meta" },
  instagram: { hashtag: "all", mention: "meta" },
  facebook: { url: "full", hashtag: "all" },
  youtube: { url: "full", hashtag: "all", mention: "youtube" },
  tiktok: { hashtag: "all", mention: "meta" },
  discord: { url: "full" },
  telegram: { url: "full", hashtag: "all", mention: "telegram" },
  pinterest: {},
  reddit: { url: "full" },
  googlebusiness: {},
  unsupported: { url: "full" },
};

const urlPattern = /https?:\/\/[^\s<>"'`]+/giu;

const mentionPatterns: Record<MentionStyle, RegExp> = {
  x: /@[A-Za-z0-9_]{1,15}(?![A-Za-z0-9_@])/uy,
  fediverse: /@[A-Za-z0-9_]+(?:[.-][A-Za-z0-9_]+)*(?:@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)?/uy,
  bluesky:
    /@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+/uy,
  meta: /@[A-Za-z0-9_](?:[A-Za-z0-9_.]*[A-Za-z0-9_])?/uy,
  telegram: /@[A-Za-z][A-Za-z0-9_]{4,31}(?![A-Za-z0-9_])/uy,
  youtube: /@[A-Za-z0-9_](?:[A-Za-z0-9_.-]*[A-Za-z0-9_])?/uy,
};

// A tag needs a letter; "#1" is not a hashtag on any supported network.
const hashtagPattern = /#[\p{L}\p{M}\p{N}_]*\p{L}[\p{L}\p{M}\p{N}_]*/uy;
const cashtagPattern = /\$[A-Za-z]{1,6}(?:[._][A-Za-z]{1,2})?(?![A-Za-z0-9_])/uy;
// An entity must not continue a word: "a#b", "me@example.com" and "US$5" stay text.
const entityBoundary = /[\p{L}\p{M}\p{N}_&/@#$]/u;

function trimUrlTail(value: string): string {
  while (value) {
    const last = value.at(-1)!;
    if (".,;:!?]}'\"".includes(last)) value = value.slice(0, -1);
    else if (last === ")" && value.split(")").length > value.split("(").length) {
      value = value.slice(0, -1);
    } else break;
  }
  return value;
}

function validUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return Boolean(parsed.hostname) && ["http:", "https:"].includes(parsed.protocol);
  } catch {
    return false;
  }
}

// X shows t.co links as their display_url: no scheme or "www.", cut after 25
// characters. Mastodon hides the same prefix and cuts after 30.
function urlDisplay(url: string, style: UrlDisplay): string | undefined {
  if (style === "full") return undefined;
  const bare = url.replace(/^https?:\/\/(?:www\.)?/iu, "");
  const limit = style === "x" ? 25 : 30;
  return bare.length > limit ? `${bare.slice(0, limit)}…` : bare;
}

function textToken(text: string, start: number, end: number): RichTextToken {
  return { kind: "text", text: text.slice(start, end), start, end };
}

function entityAt(
  text: string,
  index: number,
  platformRules: RichTextRules,
  state: { hashtags: number },
): RichTextToken | undefined {
  const char = text[index];
  if (index > 0 && entityBoundary.test(text[index - 1])) return undefined;
  const match = (pattern: RegExp) => {
    pattern.lastIndex = index;
    return pattern.exec(text)?.[0];
  };
  if (char === "#" && platformRules.hashtag) {
    const tag = match(hashtagPattern);
    if (!tag) return undefined;
    state.hashtags += 1;
    if (platformRules.hashtag === "first" && state.hashtags > 1) return undefined;
    return { kind: "hashtag", text: tag, start: index, end: index + tag.length };
  }
  if (char === "@" && platformRules.mention) {
    const mention = match(mentionPatterns[platformRules.mention]);
    if (!mention || mention.length < 2) return undefined;
    return { kind: "mention", text: mention, start: index, end: index + mention.length };
  }
  if (char === "$" && platformRules.cashtag) {
    const cashtag = match(cashtagPattern);
    if (!cashtag) return undefined;
    return { kind: "cashtag", text: cashtag, start: index, end: index + cashtag.length };
  }
  return undefined;
}

function tagEntities(
  text: string,
  start: number,
  end: number,
  platformRules: RichTextRules,
  state: { hashtags: number },
  tokens: RichTextToken[],
) {
  let cursor = start;
  for (let index = start; index < end; index += 1) {
    if (!"#@$".includes(text[index])) continue;
    const entity = entityAt(text, index, platformRules, state);
    if (!entity || entity.end > end) continue;
    if (entity.start > cursor) tokens.push(textToken(text, cursor, entity.start));
    tokens.push(entity);
    cursor = entity.end;
    index = entity.end - 1;
  }
  if (cursor < end) tokens.push(textToken(text, cursor, end));
}

/**
 * Splits post text into the plain runs and entities the network links, so a
 * preview colours exactly what the published post will.
 */
export function richTextTokens(text: string, platform: PreviewPlatformKey): RichTextToken[] {
  const platformRules = rules[platform] ?? rules.unsupported;
  const tokens: RichTextToken[] = [];
  const state = { hashtags: 0 };
  let cursor = 0;
  if (platformRules.url) {
    for (const match of text.matchAll(urlPattern)) {
      const start = match.index;
      const url = trimUrlTail(match[0]);
      if (!validUrl(url) || (start > 0 && /[\p{L}\p{N}_]/u.test(text[start - 1]))) continue;
      tagEntities(text, cursor, start, platformRules, state, tokens);
      tokens.push({
        kind: "url",
        text: url,
        display: urlDisplay(url, platformRules.url),
        start,
        end: start + url.length,
      });
      cursor = start + url.length;
    }
  }
  tagEntities(text, cursor, text.length, platformRules, state, tokens);
  return tokens;
}
