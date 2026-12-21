import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { commitsInRange, releaseCommitsMissingFragments } from "./changelog-coverage.mjs";

test("release coverage lists feat and fix commits that no fragment covers", () => {
  const root = mkdtempSync(path.join(tmpdir(), "openpost-changelog-coverage-"));
  const gitEnv = {
    ...process.env,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_SYSTEM: "/dev/null",
    GIT_AUTHOR_NAME: "OpenPost Changelog Coverage Test",
    GIT_AUTHOR_EMAIL: "changelog-coverage-test@openpost.local",
    GIT_COMMITTER_NAME: "OpenPost Changelog Coverage Test",
    GIT_COMMITTER_EMAIL: "changelog-coverage-test@openpost.local",
  };
  const git = (args) => {
    const result = spawnSync("git", args, { cwd: root, encoding: "utf8", env: gitEnv });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const commit = (message, files = {}) => {
    for (const [name, content] of Object.entries(files)) {
      writeFileSync(path.join(root, name), content);
    }
    git(["add", "--all"]);
    git(["commit", "--allow-empty", "-m", message]);
  };
  try {
    git(["init", "--quiet"]);
    // Fixture history must not depend on the developer's signing or hooks setup.
    git(["config", "commit.gpgsign", "false"]);
    git(["config", "tag.gpgsign", "false"]);
    git(["config", "core.hooksPath", "/dev/null"]);
    mkdirSync(path.join(root, "docs", "changes"), { recursive: true });
    commit("chore: base", {
      "docs/changes/README.md": "# Changes fragments\n",
      "docs/changes/shipped.md": "### Fixed\n\n- Already released.\n",
    });
    git(["tag", "v1.0.0"]);

    commit("fix(platform): skip refused portfolio edges (#524)", { "platform.txt": "1\n" });
    commit("feat: add a draft counter", { "composer.txt": "1\n" });
    // Covered by its own fragment.
    commit("fix(api): keep retries bounded", {
      "api.txt": "1\n",
      "docs/changes/api-retries.md": "### Fixed\n\n- Retries stay bounded.\n",
    });
    // Covered by a fragment named after its issue.
    commit("fix(media): reject empty uploads (#7)", {
      "media.txt": "1\n",
      "docs/changes/7.md": "### Fixed\n\n- Empty uploads fail.\n",
    });
    commit("fix(composer): keep empty uploads out of drafts (#7)", { "drafts.txt": "1\n" });
    // Covered by a later fragment commit for the same issue.
    commit("fix(bluesky): retry gallery storage (#9)", { "bluesky.txt": "1\n" });
    commit("docs: add the gallery fragment for #9", {
      "docs/changes/bluesky-gallery.md": "### Added\n\n- Bluesky galleries.\n",
    });
    // Removing a released fragment covers nothing.
    git(["rm", "--quiet", "docs/changes/shipped.md"]);
    commit("fix(web): drop the shipped note");
    // Commits merged with one pull request share its fragment.
    const main = git(["branch", "--show-current"]);
    git(["checkout", "--quiet", "-b", "gallery"]);
    commit("feat(gallery): add galleries", {
      "docs/changes/gallery.md": "### Added\n\n- Galleries.\n",
    });
    commit("fix(gallery): preflight sizes", { "gallery.txt": "1\n" });
    git(["checkout", "--quiet", main]);
    git(["merge", "--quiet", "--no-ff", "--no-edit", "gallery"]);
    // Covered by a later fragment commit that names its hash.
    commit("fix(editor): keep bakes valid", { "editor.txt": "1\n" });
    const editorFix = git(["rev-parse", "--short=9", "HEAD"]);
    commit(`docs: add the editor fragment\n\nCovers ${editorFix}.`, {
      "docs/changes/editor.md": "### Fixed\n\n- Bakes stay valid.\n",
    });
    // Exempt scope and opt-out trailer.
    commit("fix(ci): pin the scanner", { "ci.txt": "1\n" });
    commit("fix(server): clear lint\n\nChangelog: none", { "server.txt": "1\n" });

    const missing = releaseCommitsMissingFragments(
      commitsInRange("v1.0.0", "HEAD", { cwd: root }),
      ["7.md", "api-retries.md", "bluesky-gallery.md"],
    );
    assert.deepEqual(
      missing.map((entry) => entry.subject),
      [
        "fix(web): drop the shipped note",
        "feat: add a draft counter",
        "fix(platform): skip refused portfolio edges (#524)",
      ],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
