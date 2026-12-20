import { parseChangelog } from "../packages/changelog/src/index.js";
import {
  firstSentence,
  type Inline,
  plainText,
  presentRelease,
  releaseDemo,
  releaseDemos,
} from "../packages/changelog/src/release-items.ts";
import { readReleaseChangelog } from "./changelog-fragments.mjs";

function shortHighlight(item: Inline[]) {
  const demo = releaseDemo(item);
  const text = truncate(plainText(firstSentence(demo ? item.slice(0, -1) : item, 0)).trimEnd());
  return demo ? { text, demo } : { text };
}

function truncate(text: string) {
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
      const { lead, more, operator, userTotal, operatorTotal } = presentRelease(groups, 5);
      const demos = releaseDemos([...lead, ...more, ...operator]);
      return {
        version: label,
        date,
        total: userTotal + operatorTotal,
        ...(demos.size > releaseDemos(lead).size && { galleryDemoCount: demos.size }),
        groups: lead.map(({ kind, items }) => ({ kind, items: items.map(shortHighlight) })),
      };
    });
}
