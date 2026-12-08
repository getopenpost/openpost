import { expect, it } from "vitest";
import { normalizePreviewPlatform } from "./model";

it.each([
  ["twitter", "x"],
  ["  TWITTER:example.com  ", "x"],
  ["gmb", "googlebusiness"],
  ["GOOGLE_BUSINESS:example.com", "googlebusiness"],
  ["googlebusiness", "googlebusiness"],
  ["Mastodon:example.social", "mastodon"],
  ["not-a-provider", "unsupported"],
  ["constructor", "unsupported"],
] as const)("normalizes the account platform %s to %s", (raw, expected) => {
  expect(normalizePreviewPlatform(raw)).toBe(expected);
});
