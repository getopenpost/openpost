# Changes fragments

Create per-ticket changelog entries here as `docs/changes/<name>.md`
(descriptive names are fine; parallel tickets never conflict).

Each file should group items under `### Added`, `### Changed`, `### Fixed`, etc.:

```
### Fixed

- Describe the user-visible fix.
```

`feat` and `fix` commits need a fragment. Pull request CI fails when none of
the pull request's commits adds one; pushes to `main` only warn. Scopes that
never reach users (`build`, `ci`, `deps`, `docs`, `e2e`, `marketing`,
`release`, `tasks`, `test`, `tests`) are exempt, and any other commit can opt
out with a `Changelog: none` trailer.

Before tagging, `bun run release -- ship` stops on `feat` and `fix` commits
since the last published release that no fragment covers. A commit is covered
by a fragment it adds or edits, by a fragment from the same merged pull request,
by a fragment named after an issue in its subject (`<issue>.md`), or by a commit
that adds a fragment and names the same issue or the commit's hash. To document
earlier commits, add their fragments in one commit whose message names those
commits' hashes, then rerun. Rerun with `OPENPOST_RELEASE_ALLOW_UNDOCUMENTED=1`
if the rest do not affect users.

Tag CI merges fragments with the `CHANGELOG.md` `[Unreleased]` section in
memory to build the draft release notes, so releases need no changelog
commit. After the release publishes, the release workflow records the
shipped section into `CHANGELOG.md` as a bot commit and deletes exactly the
fragments the tag contained. Fragments added after the tag stay for the next
release.

`bun scripts/release-notes.mjs <tag>` previews the notes for a tag from the
current working tree. `bun scripts/record-release-changelog.mjs <tag>` is the
CI recorder; it pins fragments to the tag and refuses empty releases.

## Show a small change

Add a short scene in `tests/capture/changelog.spec.ts`. Use a new, lowercase,
hyphenated test title for each clip. Set up a local sample workspace, wait for
the control, then put just the interaction in `record`. Check the saved result
afterwards. Run one scene from the repository root with, for example,
`bun run capture:changelog -g youtube-translations`. It records the app, checks
the result and prints a Markdown link. Avoid running unrelated scenes when
adding a clip. Never overwrite a shipped URL.

For a screen recording you already have, run
`bun run encode:changelog my-change /path/to/recording.mov 2 7` to take seven
seconds starting at second two. Use sample data and crop to the relevant
control. An 800 × 720 frame fits the page. Leave a moment to read the result.

Review the silent loop and its poster for legibility and private information.
Commit the MP4 and WebP in `apps/marketing/static/changelog-clips/` along with
the fragment. Keep sources and intermediates in ignored `tmp/changelog/`.
Each pair must fit in 500 kB. The encoder strips audio and metadata, limits
the width to 960 pixels and enforces a duration of 5 to 10 seconds.

Paste the printed link at the end of the bullet. The public changelog groups
the posters by release. Each poster and its matching note open the same player.
What’s New plays highlights on demand and links to the full gallery. GitHub
and feed readers keep a direct link you can also share.

For a short gallery title and caption, add the filename without `.mp4` to
`config/changelog-captions.json`. Use `**Feature name**\nWhat someone can do.`
The gallery and Discord share this copy. They fall back to the first sentence
of the note.

## Discord announcements

The release workflow turns each demo link into a ▶️. For releases with more
than four demos, the announcement links to the whole gallery and sends four
highlights in one follow-up. Smaller releases include all their clips.

If delivery stops, check the channel and the message IDs in the workflow
summary before sending anything else. Run **Announce Release** with the
published tag and the original Discord message ID. Use `edit` to refresh
only the notes, `clip` with a single missing filename stem to send that
video, or `edit-and-clips` if no clips have been sent yet. Use `publish`
only when there is no announcement.
