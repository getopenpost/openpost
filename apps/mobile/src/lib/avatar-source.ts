// Account and workspace avatar source contract.
//
// The data already reaches the app (SocialAccount.account_avatar_url,
// analytics AccountOverview.avatar_url, Workspace.avatar_url), but avatar URLs
// can be server-relative public paths (for example the LinkedIn cache served
// from /avatars/). mediaImageSource only rewrites and credentials protected
// /media/ paths, so a relative /avatars/ URL would reach expo-image unresolved.
//
// Rules this module honors (shared with media-source.ts, never widened):
// - Same-origin server paths are absolutized so expo-image can fetch them.
// - The bearer is attached only for same-origin protected /media/ paths.
// - Local (file://, content://, data:) and external URLs pass through untouched
//   with no Authorization header.
// - Same-origin avatars carry configured proxy credentials. Public avatars
//   without credentials are cacheable; credentialed previews opt out of disk cache.

import type { ServerHeader } from "./server-headers";
import { mediaImageSource, type MediaSource } from "./media-source";

// Monogram rule shared with the web account avatar
// (apps/web/src/lib/components/social-account-avatar.svelte): the first and
// last word initials, or the first two characters of a single word.
export function accountInitials(name: string): string {
  const normalized = name.trim().replace(/^@+/, "").trim();
  if (!normalized) return "?";
  const words = normalized.split(/\s+/);
  const initials =
    words.length > 1
      ? [graphemes(words[0])[0], graphemes(words[words.length - 1])[0]]
      : graphemes(normalized).slice(0, 2);
  return initials.join("").toUpperCase();
}

const JOINS_PREVIOUS = /^[\p{Mark}\p{Emoji_Modifier}\u200d\u{e0020}-\u{e007f}]$/u;
const REGIONAL_INDICATOR = /^\p{Regional_Indicator}$/u;

/** Splits text into the characters a reader sees. Hermes has no Intl.Segmenter. */
function graphemes(text: string): string[] {
  if (typeof Intl.Segmenter === "function") {
    const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
    return Array.from(segmenter.segment(text), ({ segment }) => segment);
  }
  const clusters: string[] = [];
  for (const character of Array.from(text)) {
    const previous = clusters[clusters.length - 1];
    if (
      previous !== undefined &&
      (JOINS_PREVIOUS.test(character) ||
        previous.endsWith("\u200d") ||
        (REGIONAL_INDICATOR.test(character) && REGIONAL_INDICATOR.test(previous)))
    ) {
      clusters[clusters.length - 1] = previous + character;
    } else {
      clusters.push(character);
    }
  }
  return clusters;
}

export type AvatarSource = MediaSource & {
  // True when the source carries no credential and may enter the image cache.
  cacheable: boolean;
};

export function avatarImageSource(
  uri: string,
  serverBaseUrl: string,
  token: string | null,
  headers: ServerHeader[] = [],
): AvatarSource {
  const resolved = mediaImageSource(uri, serverBaseUrl, token, headers);
  if (resolved.headers) {
    return { ...resolved, cacheable: false };
  }
  if (resolved.uri.startsWith("/")) {
    try {
      const server = new URL(serverBaseUrl);
      const absolute = new URL(resolved.uri, `${serverBaseUrl}/`);
      if (absolute.origin === server.origin) {
        return { uri: absolute.toString(), cacheable: true };
      }
    } catch {
      // No usable server base: leave the relative URI untouched.
    }
  }
  return { ...resolved, cacheable: true };
}
