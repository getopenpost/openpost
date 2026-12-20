import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { releaseHighlights } from "./release-highlights.ts";

test("the update dialog previews five short highlights and counts every change", (t) => {
  const root = mkdtempSync(join(tmpdir(), "openpost-highlights-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "changes"));
  writeFileSync(
    join(root, "CHANGELOG.md"),
    `# Changelog

## [Unreleased]

### Added

- Open **Posts** to see drafts. Filter them by status.
- Schedule posts with ${"a very long description ".repeat(9)}and a photo.
- Add a [poll](https://openpo.st/docs/polls). [Watch the demo](https://openpo.st/changelog-clips/add-poll.mp4)
- Trim a [video](https://example.com/tutorial.mp4)
- Preview a post.
- Upload a photo.

### Maintenance

- Updated deployment tools.
`,
  );
  const [release] = releaseHighlights(root);
  assert.equal(release.total, 7);
  const items = release.groups.flatMap((group) => group.items);
  assert.equal(items.length, 5);
  assert.deepEqual(items[0], { text: "Open Posts to see drafts." });
  assert.ok(items[1].text.length <= 140 && items[1].text.endsWith("…"));
  assert.deepEqual(items[2], {
    text: "Add a poll.",
    demo: "https://openpo.st/changelog-clips/add-poll.mp4",
  });
  assert.deepEqual(items[3], { text: "Trim a video" });
  assert.deepEqual(items[4], { text: "Preview a post." });
});
