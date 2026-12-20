import { parseChangelog } from "../packages/changelog/src/index.js";
import {
  firstSentence,
  type Inline,
  plainText,
  presentRelease,
} from "../packages/changelog/src/release-items.ts";
import { readReleaseChangelog } from "./changelog-fragments.mjs";

function shortHighlight(item: Inline[]) {
  const last = item.at(-1);
  const hasDemo =
    last?.type === "link" &&
    /^https:\/\/openpo\.st\/changelog-clips\/[a-z0-9]+(?:-[a-z0-9]+)*\.mp4$/.test(last.href);
  const text = plainText(firstSentence(hasDemo ? item.slice(0, -1) : item, 0)).trimEnd();
  if (text.length <= 140) return text;
  // Prefer ending at a phrase boundary, keeping enough context for the preview.
  const clause = text.indexOf(", ", 95);
  const end = clause >= 0 && clause < 140 ? clause : text.lastIndexOf(" ", 120);
  const prefix = end > 0 ? text.slice(0, end) : Array.from(text).slice(0, 139).join("");
  return prefix.replace(/[,;:]$/, "") + "…";
}

// The release workflow reuses the tested frontend artifact. The binary knows
// the tag, while this build still has that release's notes under Unreleased.
export function releaseHighlights(root: string) {
  return parseChangelog(readReleaseChangelog(root))
    .filter(({ label }) => label === "Unreleased" || /^\d+\.\d+\.\d+$/.test(label))
    .slice(0, 6)
    .map(({ label, date, groups }) => {
      const { lead, userTotal, operatorTotal } = presentRelease(groups, 5);
      return {
        version: label,
        date,
        total: userTotal + operatorTotal,
        groups: lead.map(({ kind, items }) => ({ kind, items: items.map(shortHighlight) })),
      };
    });
}
