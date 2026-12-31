import { isPictographic, unicode15Graphemes } from "./graphemes";
import { trimUnicodeSpace } from "./space";
import { TOP_LEVEL_DOMAINS } from "./tlds";

export const YOUTUBE_DESCRIPTION_MAX_BYTES = 5000;

export const DEFAULT_PLATFORM_CHAR_LIMIT = 280;
export const X_STANDARD_CHAR_LIMIT = 280;
export const X_PREMIUM_CHAR_LIMIT = 25_000;
const X_TRANSFORMED_URL_LENGTH = 23;

// How the server finds the end of a link (pathCont in mvdan.cc/xurls/v2):
// brackets count only in balanced pairs, and a link never ends in punctuation.
const LINK_UNICODE =
  "\\u00a1-\\u167f\\u1681-\\u1fff\\u200b-\\u2027\\u202a-\\u202e\\u2030-\\u205e\\u2060-\\u2fff" +
  "\\u3001-\\ud7ff\\ue000-\\ufdcf\\ufdf0-\\uffef\\u{10000}-\\u{dfffd}\\u{e1000}-\\u{10fffd}";
const LINK_CHARACTER = `[a-z0-9\\-._~%!$&'*+,;=:@/?#\\\\${LINK_UNICODE}]`;
const LINK_LAST_CHARACTER = `(?:[a-z0-9\\-_~%$&+=/#]|(?!\\p{Po})[${LINK_UNICODE}])`;
const LINK_BRACKETS = ["()", "[]", "{}"]
  .map(([open, close]) => {
    const inner = `\\${open}${LINK_CHARACTER}*\\${close}`;
    return `\\${open}(?:${LINK_CHARACTER}|${inner})*\\${close}`;
  })
  .join("|");
const LINK_TAIL = `(?:${LINK_CHARACTER}*(?:${LINK_BRACKETS}|${LINK_LAST_CHARACTER}))+`;

const DOMAIN_LABEL = "[\\p{L}\\p{M}\\p{N}](?:[\\p{L}\\p{M}\\p{N}-]{0,61}[\\p{L}\\p{M}\\p{N}])?";
const DOMAIN = `${DOMAIN_LABEL}(?:\\.${DOMAIN_LABEL})+`;
// A link with its scheme, an email address, or a bare domain. Only start a bare
// domain at the first label: retrying every suffix of a long dotted string
// makes invalid domains quadratic. After "_" or "@" only "www." opens a link.
// The server also links email.
const X_LINK_PATTERN = new RegExp(
  `(?:(?:https?|s?ftp|ssh|git|wss?)://|mailto:)${LINK_TAIL}` +
    `|(?<![a-z0-9._%+-])[a-z0-9._%+-]+@(?<email>${DOMAIN})` +
    `|(?<![\\p{L}\\p{M}\\p{N}])(?<![\\p{L}\\p{M}\\p{N}]\\.)(?:(?<![@_])|(?=www\\.))(?<domain>${DOMAIN})`,
  "giu",
);
const X_DOMAIN_TAIL_PATTERN = new RegExp(`(?::[0-9]+)?(?:/(?:${LINK_TAIL})?)?`, "iuy");
const MASTODON_URL_LENGTH = 23;
const MASTODON_URL_PATTERN = new RegExp(`https?://${LINK_TAIL}`, "giu");
const MASTODON_REMOTE_MENTION_PATTERN = /(^|[^/\w])@([a-z0-9_]+)@[a-z0-9.-]+[a-z0-9]+/giu;
// An http(s) link whose host ends in a dot and a top-level domain, the part of
// twitter-text's validDomain Mastodon relies on to decide what is a link.
const MASTODON_LINK_HOST =
  /^https?:\/\/(?:[^/?#@]*@)?[^/?#:]+\.(?:\p{L}{2,}|xn--[a-z0-9-]+)(?::\d+)?(?:[/?#]|$)/iu;
const encoder = new TextEncoder();
const REGIONAL_INDICATOR_G = /\p{Regional_Indicator}/gu;

export interface PlatformLimitDefinition {
  key: string;
  name: string;
  charLimit: number;
  media: string;
  note: string;
}

export const PLATFORM_LIMITS = {
  x: {
    key: "x",
    name: "X",
    charLimit: X_STANDARD_CHAR_LIMIT,
    media: "Up to 4 images or 1 MP4 video",
    note: "Connected accounts use the limits reported by their X subscription tier.",
  },
  mastodon: {
    key: "mastodon",
    name: "Mastodon",
    charLimit: 500,
    media: "Up to 4 attachments",
    note: "Instance rules can vary.",
  },
  pixelfed: {
    key: "pixelfed",
    name: "Pixelfed",
    charLimit: 500,
    media: "Up to 4 photos, or one album of 2-4 photos",
    note: "Photo-first. Instance rules can vary.",
  },
  peertube: {
    key: "peertube",
    name: "PeerTube",
    charLimit: 5000,
    media: "Exactly one video per channel",
    note: "A title and channel are required. Instance quota and transcoding apply.",
  },
  lemmy: {
    key: "lemmy",
    name: "Lemmy",
    charLimit: 50000,
    media: "Text, link, or one image per community post",
    note: "A community and title are required. Community rules apply.",
  },
  piefed: {
    key: "piefed",
    name: "PieFed",
    charLimit: 50000,
    media: "Text, link, or one image per community post",
    note: "A community and title are required. Community rules apply.",
  },
  bluesky: {
    key: "bluesky",
    name: "Bluesky",
    charLimit: 300,
    media: "Up to 4 images or 1 MP4 video",
    note: "Video is MP4-only and cannot be mixed with images.",
  },
  devnull: {
    key: "devnull",
    name: "dev/null",
    charLimit: 4000,
    media: "Up to 3 JPEG, PNG, or WebP images",
    note: "Commits are signed with your SSH key; new accounts need approval before posts go public.",
  },
  linkedin: {
    key: "linkedin",
    name: "LinkedIn",
    charLimit: 3000,
    media: "One image, video, or document, or 2-20 images",
    note: "Thread replies publish as comments. Use the focused editor for videos and documents.",
  },
  threads: {
    key: "threads",
    name: "Threads",
    charLimit: 500,
    media: "One media item or a 2-20 item carousel",
    note: "Media must be served from public HTTPS URLs.",
  },
  facebook: {
    key: "facebook",
    name: "Facebook Pages",
    charLimit: 63206,
    media: "One image/video, a 2-10 photo post, or one Story item",
    note: "Pages publishing depends on Meta permissions and app review.",
  },
  instagram: {
    key: "instagram",
    name: "Instagram Professional",
    charLimit: 2200,
    media: "One image/video or a 2-20 item carousel",
    note: "Business or Creator accounts linked to Facebook Pages.",
  },
  tiktok: {
    key: "tiktok",
    name: "TikTok",
    charLimit: 2200,
    media: "One video or 1-35 JPEG/WebP photos",
    note: "Public link checks and app review may apply.",
  },
  youtube: {
    key: "youtube",
    name: "YouTube",
    charLimit: YOUTUBE_DESCRIPTION_MAX_BYTES,
    media: "Exactly one video",
    note: "Private by default. Unaudited Google projects may force private uploads.",
  },
  pinterest: {
    key: "pinterest",
    name: "Pinterest",
    charLimit: 800,
    media: "One image, up to 5 images, or one MP4 video",
    note: "Pin descriptions use this limit.",
  },
  googlebusiness: {
    key: "googlebusiness",
    name: "Google Business",
    charLimit: 1500,
    media: "One optional JPEG or PNG image",
    note: "Google reviews every post before it appears on the Business Profile.",
  },
  telegram: {
    key: "telegram",
    name: "Telegram",
    charLimit: 4096,
    media: "Up to 10 media items in one group",
    note: "Captions use a separate 1,024-character limit; public bot use remains gated on live certification.",
  },
  discord: {
    key: "discord",
    name: "Discord",
    charLimit: 2000,
    media: "Up to 10 files, using a safe 10 MiB limit for each file",
    note: "Discord webhooks can publish and delete messages, but cannot read a channel inbox.",
  },
} satisfies Record<string, PlatformLimitDefinition>;

export function countUTF8Bytes(text: string): number {
  return encoder.encode(text).length;
}

export function countPlatformText(platformKey: string, text: string): number {
  platformKey = platformKey.trim().toLowerCase();
  if (platformKey === "youtube") return countUTF8Bytes(trimUnicodeSpace(text));
  if (platformKey === "tiktok") return trimUnicodeSpace(text).length;
  if (platformKey === "threads") return countThreadsText(text);
  if (platformKey === "bluesky") return countSegments(unicode15Graphemes(text));
  if (platformKey === "mastodon")
    return countSegments(unicode15Graphemes(mastodonCountableText(text)));
  if (platformKey !== "x") return countSegments(text);
  const normalized = text.normalize("NFC");

  let length = 0;
  let cursor = 0;
  for (const [start, end] of xLinks(normalized)) {
    length += xWeightedTextSegmentLength(normalized.slice(cursor, start));
    length += X_TRANSFORMED_URL_LENGTH;
    cursor = end;
  }
  return length + xWeightedTextSegmentLength(normalized.slice(cursor));
}

function* xLinks(text: string): Generator<[start: number, end: number]> {
  X_LINK_PATTERN.lastIndex = 0;
  for (let match; (match = X_LINK_PATTERN.exec(text));) {
    const { email, domain } = match.groups!;
    const host = email ?? domain;
    let end = match.index + match[0].length;
    if (host) {
      const hostStart = end - host.length;
      const hostLength = publicDomainLength(host, text[end]);
      if (!hostLength) {
        // "Shipped.https://example.com": the last label can still open a link.
        X_LINK_PATTERN.lastIndex = hostStart + host.lastIndexOf(".") + 1;
        continue;
      }
      end = hostStart + hostLength;
      if (domain) {
        X_DOMAIN_TAIL_PATTERN.lastIndex = end;
        end += X_DOMAIN_TAIL_PATTERN.exec(text)![0].length;
      }
      X_LINK_PATTERN.lastIndex = end;
    }
    yield [match.index, end];
  }
}

/**
 * The part of a dotted name that ends in a top-level domain, as in
 * "example.com-based". `next` is the character after the name.
 */
function publicDomainLength(host: string, next: string | undefined): number {
  for (let dot = host.lastIndexOf("."); dot > 0; dot = host.lastIndexOf(".", dot - 1)) {
    const label = host.slice(dot + 1).split(".", 1)[0];
    const punycode = /^xn--[a-z0-9-]+/i.exec(label)?.[0];
    if (punycode) return dot + 1 + punycode.length;
    // "comx" is another word, but "com-" and "comを" end in "com". Names in other
    // scripts need no space after them, so look for the longest one that fits.
    // Check a Latin-letter prefix ahead of ASCII-only so mixed-ASCII Latin TLDs
    // like "vermögensberater" and "vermögensberatung" are not shadowed by "verm".
    const ascii = /^[a-z0-9]+/i.exec(label)?.[0];
    const latin = /^[a-z0-9\u00c0-\u024f]+/i.exec(label)?.[0];
    const names = ascii
      ? latin && latin !== ascii
        ? [latin, ascii]
        : [ascii]
      : Array.from({ length: label.length }, (_, cut) => label.slice(0, label.length - cut));
    const name = names.find((candidate) => TOP_LEVEL_DOMAINS.has(candidate.toLowerCase()));
    if (!name) continue;
    const length = dot + 1 + name.length;
    // "_" is part of a Latin word, so "example.com_" does not end in "com".
    if (ascii && next === "_" && length === host.length) continue;
    return length;
  }
  return 0;
}

function countSegments(segments: Iterable<string>): number {
  let count = 0;
  for (const _ of segments) count++;
  return count;
}

// Threads counts one per grapheme, except an emoji grapheme, which counts its
// UTF-8 bytes (developers.facebook.com/documentation/threads/posts,
// Limitations). An emoji grapheme holds an Extended_Pictographic code point, is
// a flag (a pair of regional indicators), a skin-tone modifier, or a keycap
// sequence (U+20E3).
function countThreadsText(text: string): number {
  let length = 0;
  for (const cluster of unicode15Graphemes(text)) {
    length += isThreadsEmoji(cluster) ? countUTF8Bytes(cluster) : 1;
  }
  return length;
}

function isThreadsEmoji(cluster: string): boolean {
  return (
    [...cluster].some(isPictographic) ||
    /[\u{1f3fb}-\u{1f3ff}]/u.test(cluster) ||
    cluster.includes("\u20e3") ||
    (cluster.match(REGIONAL_INDICATOR_G) ?? []).length >= 2
  );
}

// Mastodon counts the graphemes of a status after counting each http(s) link as
// 23 characters and each @user@domain mention as @user (countable_length in
// app/validators/status_length_validator.rb).
function mastodonCountableText(text: string): string {
  return text
    .replace(MASTODON_URL_PATTERN, (url) =>
      MASTODON_LINK_HOST.test(url) ? "x".repeat(MASTODON_URL_LENGTH) : url,
    )
    .replace(MASTODON_REMOTE_MENTION_PATTERN, "$1@$2");
}

function xWeightedTextSegmentLength(text: string): number {
  let length = 0;
  for (const cluster of unicode15Graphemes(text)) {
    length += xClusterWeight(cluster);
  }
  return length;
}

function xClusterWeight(cluster: string): number {
  const first = cluster.codePointAt(0)!;
  if (cluster.length === (first > 0xffff ? 2 : 1)) return xCodePointWeight(first);
  let length = 0;
  let regionalIndicators = 0;
  for (const character of cluster) {
    const codePoint = character.codePointAt(0)!;
    if (
      codePoint === 0x200d ||
      codePoint === 0xfe0f ||
      codePoint === 0x20e3 ||
      (codePoint >= 0x1f3fb && codePoint <= 0x1f3ff) ||
      (codePoint >= 0xe0020 && codePoint <= 0xe007f)
    ) {
      return 2;
    }
    if (codePoint >= 0x1f1e6 && codePoint <= 0x1f1ff) regionalIndicators += 1;
    length += xCodePointWeight(codePoint);
  }
  return regionalIndicators >= 2 ? 2 : length;
}

function xCodePointWeight(codePoint: number): number {
  if (
    (codePoint >= 0 && codePoint <= 0x10ff) ||
    (codePoint >= 0x2000 && codePoint <= 0x200d) ||
    (codePoint >= 0x2010 && codePoint <= 0x201f) ||
    (codePoint >= 0x2032 && codePoint <= 0x2037)
  ) {
    return 1;
  }
  return 2;
}
