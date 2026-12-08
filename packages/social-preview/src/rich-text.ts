import type { PreviewMentionRange, PreviewPlatformKey } from "./model";

export type RichTextKind = "text" | "url" | "hashtag" | "mention" | "cashtag";

export interface RichTextToken {
  kind: RichTextKind;
  /** The source characters, unchanged. */
  text: string;
  /** What the network displays for this token, when it differs from the source. */
  display?: string;
  /** Link target for URL tokens, when it differs from the raw source text. */
  href?: string;
  /** Offsets into the source text. */
  start: number;
  end: number;
}

type UrlDisplay = "full" | "x" | "mastodon";
type MentionStyle =
  | "x"
  | "fediverse"
  | "bluesky"
  | "meta"
  | "telegram"
  | "youtube"
  | "discord"
  | "reddit"
  | "community";

interface RichTextRules {
  /** How a linked URL is displayed; absent means the network leaves URLs as plain text. */
  url?: UrlDisplay;
  /** Auto-link bare domains like "openpo.st/docs" or "www.example.com". */
  bareUrl?: boolean;
  /** Render Markdown links "[label](https://...)" as linked label text. */
  markdownLink?: boolean;
  /** Render angle-bracket links "<https://...>" as Discord does for suppressed embeds. */
  angleUrl?: boolean;
  /** "first" links only the first tag, as Threads turns one tag into the post's topic. */
  hashtag?: "all" | "first";
  mention?: MentionStyle;
  cashtag?: boolean;
}

// Entities each network highlights in post text. LinkedIn and Facebook only
// link mentions chosen from their own pickers, so a typed "@name" stays text
// unless selected mention ranges are provided.
const rules: Record<PreviewPlatformKey, RichTextRules> = {
  x: { url: "x", bareUrl: true, hashtag: "all", mention: "x", cashtag: true },
  mastodon: { url: "mastodon", hashtag: "all", mention: "fediverse" },
  pixelfed: { url: "mastodon", hashtag: "all", mention: "fediverse" },
  peertube: { url: "full" },
  lemmy: { url: "full", markdownLink: true, mention: "community" },
  piefed: { url: "full", markdownLink: true, mention: "community" },
  bluesky: { url: "full", bareUrl: true, hashtag: "all", mention: "bluesky" },
  devnull: { url: "full", hashtag: "all", mention: "x" },
  linkedin: { url: "full", bareUrl: true, hashtag: "all" },
  threads: { url: "full", bareUrl: true, hashtag: "first", mention: "meta" },
  instagram: { hashtag: "all", mention: "meta" },
  facebook: { url: "full", bareUrl: true, hashtag: "all" },
  youtube: { url: "full", bareUrl: true, hashtag: "all", mention: "youtube" },
  tiktok: { hashtag: "all", mention: "meta" },
  discord: { url: "full", markdownLink: true, angleUrl: true, mention: "discord" },
  telegram: { url: "full", bareUrl: true, hashtag: "all", mention: "telegram" },
  pinterest: {},
  reddit: { url: "full", markdownLink: true, mention: "reddit" },
  googlebusiness: {},
  unsupported: { url: "full" },
};

const urlPattern = /https?:\/\/[^\s<>"'`]+/giu;
const markdownLinkPattern =
  /\[([^\]\n]+)\]\((https?:\/\/[^\s<>"'`)]+(?:\([^\s<>"'`)]*\)[^\s<>"'`)]*)*)\)/giu;
const angleUrlPattern = /<(https?:\/\/[^\s<>"'`]+)>/giu;
const bareUrlPattern =
  /(?:www\.)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}(?:\/[^\s<>"'`]*)?/giu;

// Clean web TLDs safe to auto-link when written without https://.
// Ambiguous code/file extensions (e.g. .ts, .js, .sh, .rs, .md, .py) require https:// or a path.
const bareWebTlds = new Set([
  "com",
  "org",
  "net",
  "io",
  "co",
  "app",
  "dev",
  "ai",
  "st",
  "me",
  "gg",
  "tv",
  "xyz",
  "info",
  "biz",
  "edu",
  "gov",
  "uk",
  "de",
  "fr",
  "es",
  "pt",
  "br",
  "ca",
  "au",
  "jp",
  "in",
  "nl",
  "se",
  "ch",
  "it",
  "eu",
  "us",
  "ly",
  "to",
  "so",
  "fm",
  "is",
  "be",
  "at",
  "nz",
  "kr",
  "tw",
  "hk",
  "sg",
  "mx",
  "ar",
  "cl",
  "cz",
  "dk",
  "fi",
  "gr",
  "hu",
  "ie",
  "il",
  "no",
  "ro",
  "tr",
  "ua",
  "za",
  "cloud",
  "tech",
  "site",
  "online",
  "store",
  "blog",
  "news",
  "social",
  "page",
  "link",
  "design",
  "studio",
  "tools",
  "world",
  "space",
  "life",
  "work",
  "pro",
  "vc",
  "agency",
  "digital",
  "media",
  "network",
  "systems",
  "software",
  "solutions",
  "guide",
  "help",
  "run",
  "build",
  "codes",
  "zone",
  "club",
  "fun",
  "today",
  "email",
  "live",
  "video",
  "stream",
  "music",
  "games",
  "shop",
  "art",
  "pub",
  "wiki",
  "docs",
  "chat",
  "bot",
  "host",
  "fyi",
  "bio",
  "now",
  "new",
  "one",
  "top",
  "vip",
  "ink",
  "plus",
  "team",
  "group",
  "press",
]);

const mentionPatterns: Record<MentionStyle, RegExp> = {
  x: /@[A-Za-z0-9_]{1,15}(?![A-Za-z0-9_@])/uy,
  fediverse: /@[A-Za-z0-9_]+(?:[.-][A-Za-z0-9_]+)*(?:@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)?/uy,
  bluesky:
    /@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+/uy,
  meta: /@[A-Za-z0-9_](?:[A-Za-z0-9_.]*[A-Za-z0-9_])?/uy,
  telegram: /@[A-Za-z][A-Za-z0-9_]{4,31}(?![A-Za-z0-9_])/uy,
  youtube: /@[A-Za-z0-9_](?:[A-Za-z0-9_.-]*[A-Za-z0-9_])?/uy,
  discord:
    /(?:<@!?\d+>|<@&\d+>|<#\d+>|@(?:everyone|here)(?![A-Za-z0-9_.-])|@[A-Za-z0-9_](?:[A-Za-z0-9_.]*[A-Za-z0-9_])?)/uy,
  reddit: /\/?[ur]\/[A-Za-z0-9_-]{2,21}(?![A-Za-z0-9_-])/uy,
  community:
    /(?:![A-Za-z0-9_]+|@[A-Za-z0-9_]+(?:[.-][A-Za-z0-9_]+)*)@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/uy,
};

// A tag needs a letter; "#1" is not a hashtag on any supported network.
const hashtagPattern = /#[\p{L}\p{M}\p{N}_]*\p{L}[\p{L}\p{M}\p{N}_]*/uy;
const cashtagPattern = /\$[A-Za-z]{1,6}(?:[._][A-Za-z]{1,2})?(?![A-Za-z0-9_])/uy;
// An entity must not continue a word: "a#b", "me@example.com" and "US$5" stay text.
const entityBoundary = /[\p{L}\p{M}\p{N}_&/@#$]/u;
const bareUrlBoundary = /[\p{L}\p{M}\p{N}_@./#$]/u;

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

function validBareUrl(value: string): boolean {
  const slashIndex = value.indexOf("/");
  const host = (slashIndex === -1 ? value : value.slice(0, slashIndex)).toLowerCase();
  const labels = host.split(".");
  if (labels.length < 2) return false;
  const tld = labels.at(-1)!;
  if (!host.startsWith("www.") && !bareWebTlds.has(tld)) return false;
  return validUrl(`https://${value}`);
}

// X shows t.co links as their display_url: no scheme or "www.", cut after 25
// characters. Mastodon hides the same prefix and cuts after 30.
function urlDisplay(url: string, style: UrlDisplay): string | undefined {
  if (style === "full") return undefined;
  const bare = url.replace(/^(?:https?:\/\/)?(?:www\.)?/iu, "");
  const limit = style === "x" ? 25 : 30;
  return bare.length > limit ? `${bare.slice(0, limit)}…` : bare;
}

function textToken(text: string, start: number, end: number): RichTextToken {
  return { kind: "text", text: text.slice(start, end), start, end };
}

function entityStartChars(platformRules: RichTextRules): string {
  let chars = "";
  if (platformRules.hashtag) chars += "#";
  if (platformRules.cashtag) chars += "$";
  switch (platformRules.mention) {
    case "discord":
      chars += "@<";
      break;
    case "reddit":
      chars += "/ur";
      break;
    case "community":
      chars += "@!";
      break;
    case undefined:
      break;
    default:
      chars += "@";
      break;
  }
  return chars;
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
  if (platformRules.mention) {
    const canStartMention =
      (char === "@" && platformRules.mention !== "reddit") ||
      (platformRules.mention === "discord" && char === "<") ||
      (platformRules.mention === "reddit" && (char === "/" || char === "u" || char === "r")) ||
      (platformRules.mention === "community" && char === "!");
    if (canStartMention) {
      const mention = match(mentionPatterns[platformRules.mention]);
      if (mention && mention.length >= 2) {
        return { kind: "mention", text: mention, start: index, end: index + mention.length };
      }
    }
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
  const triggers = entityStartChars(platformRules);
  if (!triggers) {
    if (start < end) tokens.push(textToken(text, start, end));
    return;
  }
  let cursor = start;
  for (let index = start; index < end; index += 1) {
    if (!triggers.includes(text[index])) continue;
    const entity = entityAt(text, index, platformRules, state);
    if (!entity || entity.end > end) continue;
    if (entity.start > cursor) tokens.push(textToken(text, cursor, entity.start));
    tokens.push(entity);
    cursor = entity.end;
    index = entity.end - 1;
  }
  if (cursor < end) tokens.push(textToken(text, cursor, end));
}

function validExplicitMentions(
  text: string,
  mentions?: readonly PreviewMentionRange[],
): PreviewMentionRange[] {
  if (!mentions || mentions.length === 0) return [];
  const valid: PreviewMentionRange[] = [];
  for (const span of mentions) {
    if (
      !Number.isSafeInteger(span.start) ||
      !Number.isSafeInteger(span.end) ||
      span.start < 0 ||
      span.end <= span.start ||
      span.end > text.length
    )
      continue;
    valid.push({ start: span.start, end: span.end });
  }
  valid.sort((a, b) => a.start - b.start || a.end - b.end);
  const nonOverlapping: PreviewMentionRange[] = [];
  let prevEnd = 0;
  for (const span of valid) {
    if (span.start < prevEnd) continue;
    nonOverlapping.push(span);
    prevEnd = span.end;
  }
  return nonOverlapping;
}

function collectUrlTokens(
  text: string,
  start: number,
  end: number,
  platformRules: RichTextRules,
): RichTextToken[] {
  if (!platformRules.url) return [];
  const slice = text.slice(start, end);
  const candidates: RichTextToken[] = [];

  if (platformRules.markdownLink) {
    for (const match of slice.matchAll(markdownLinkPattern)) {
      const tokenStart = start + match.index;
      const label = match[1];
      const href = match[2];
      if (!validUrl(href)) continue;
      candidates.push({
        kind: "url",
        text: match[0],
        display: label,
        href,
        start: tokenStart,
        end: tokenStart + match[0].length,
      });
    }
  }

  if (platformRules.angleUrl) {
    for (const match of slice.matchAll(angleUrlPattern)) {
      const tokenStart = start + match.index;
      const href = match[1];
      if (!validUrl(href)) continue;
      candidates.push({
        kind: "url",
        text: match[0],
        display: href,
        href,
        start: tokenStart,
        end: tokenStart + match[0].length,
      });
    }
  }

  for (const match of slice.matchAll(urlPattern)) {
    const tokenStart = start + match.index;
    const url = trimUrlTail(match[0]);
    if (!validUrl(url) || (tokenStart > 0 && /[\p{L}\p{N}_]/u.test(text[tokenStart - 1]))) continue;
    candidates.push({
      kind: "url",
      text: url,
      display: urlDisplay(url, platformRules.url),
      href: url,
      start: tokenStart,
      end: tokenStart + url.length,
    });
  }

  if (platformRules.bareUrl) {
    for (const match of slice.matchAll(bareUrlPattern)) {
      const tokenStart = start + match.index;
      if (tokenStart > 0 && bareUrlBoundary.test(text[tokenStart - 1])) continue;
      const raw = trimUrlTail(match[0]);
      if (!validBareUrl(raw)) continue;
      candidates.push({
        kind: "url",
        text: raw,
        display: urlDisplay(raw, platformRules.url),
        href: `https://${raw}`,
        start: tokenStart,
        end: tokenStart + raw.length,
      });
    }
  }

  // Prefer earlier start, then longer match (so markdown/angle links beat inner URLs).
  candidates.sort((a, b) => a.start - b.start || b.end - a.end);
  const selected: RichTextToken[] = [];
  let cursor = start;
  for (const token of candidates) {
    if (token.start < cursor) continue;
    selected.push(token);
    cursor = token.end;
  }
  return selected;
}

function scanPlainSlice(
  text: string,
  start: number,
  end: number,
  platformRules: RichTextRules,
  state: { hashtags: number },
  tokens: RichTextToken[],
) {
  let cursor = start;
  for (const urlToken of collectUrlTokens(text, start, end, platformRules)) {
    tagEntities(text, cursor, urlToken.start, platformRules, state, tokens);
    tokens.push(urlToken);
    cursor = urlToken.end;
  }
  tagEntities(text, cursor, end, platformRules, state, tokens);
}

/**
 * Splits post text into the plain runs and entities the network links, so a
 * preview colours exactly what the published post will. Explicit selected
 * mention ranges take precedence over regex scanning so multi-word roles or
 * organization mentions highlight accurately on every network.
 */
export function richTextTokens(
  text: string,
  platform: PreviewPlatformKey,
  mentions?: readonly PreviewMentionRange[],
): RichTextToken[] {
  const platformRules = rules[platform] ?? rules.unsupported;
  const tokens: RichTextToken[] = [];
  const state = { hashtags: 0 };
  const explicit = validExplicitMentions(text, mentions);
  let cursor = 0;
  for (const span of explicit) {
    if (span.start > cursor) {
      scanPlainSlice(text, cursor, span.start, platformRules, state, tokens);
    }
    tokens.push({
      kind: "mention",
      text: text.slice(span.start, span.end),
      start: span.start,
      end: span.end,
    });
    cursor = span.end;
  }
  if (cursor < text.length) {
    scanPlainSlice(text, cursor, text.length, platformRules, state, tokens);
  }
  return tokens;
}
