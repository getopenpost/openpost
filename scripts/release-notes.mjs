import { prepareReleaseChangelog, releaseNotesForTag } from "../packages/changelog/src/index.js";
import { publishedStableReleaseTag } from "./published-release-tag.mjs";
import { readReleaseChangelog } from "./changelog-fragments.mjs";

const tag = process.argv[2];
if (!tag) {
  process.stderr.write("usage: bun scripts/release-notes.mjs <tag>\n");
  process.exit(1);
}

// Release notes build from the tagged working tree, never from a prepared
// CHANGELOG section: fragments in docs/changes/ merge into [Unreleased]
// in memory, so tagging needs no changelog commit. The post-publish
// recorder reuses the same merge, which keeps the published notes and the
// recorded CHANGELOG section identical.
const merged = readReleaseChangelog(process.cwd());
const releaseDate = new Date().toISOString().slice(0, 10);
let publishedTag = "";
try {
  publishedTag = publishedStableReleaseTag({ excludeTag: tag });
} catch (error) {
  process.stderr.write(
    `release-notes: could not determine the latest published release (${error.message}); continuing without carry-forward\n`,
  );
}
const prepared = prepareReleaseChangelog(merged, tag, releaseDate, { publishedTag });
process.stdout.write(`${releaseNotesForTag(prepared, tag)}\n`);
