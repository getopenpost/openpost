import { parseChangelog } from "../packages/changelog/src/index.js";
import {
  firstSentence,
  plainText,
  presentRelease,
} from "../packages/changelog/src/release-items.ts";
import { readReleaseChangelog } from "./changelog-fragments.mjs";

// The release workflow reuses the tested frontend artifact. The binary knows
// the tag, while this build still has that release's notes under Unreleased.
export function releaseHighlights(root: string) {
  return parseChangelog(readReleaseChangelog(root))
    .filter(({ label }) => label === "Unreleased" || /^\d+\.\d+\.\d+$/.test(label))
    .slice(0, 6)
    .map(({ label, date, groups }) => ({
      version: label,
      date,
      groups: presentRelease(groups, 5).lead.map(({ kind, items }) => ({
        kind,
        items: items.map((item) => plainText(firstSentence(item))),
      })),
    }));
}
