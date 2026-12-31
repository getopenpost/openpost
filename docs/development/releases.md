# Releases and Versioning

OpenPost follows [Semantic Versioning 2.0.0](https://semver.org/) and derives the normal release bump from [Conventional Commits](https://www.conventionalcommits.org/).

| Commit impact                          | Version change | Example                |
| -------------------------------------- | -------------- | ---------------------- |
| Backward-compatible fix or maintenance | Patch          | `v1.27.9` → `v1.27.10` |
| Backward-compatible feature            | Minor          | `v1.27.9` → `v1.28.0`  |
| Breaking API or product change         | Major          | `v1.27.9` → `v2.0.0`   |

`feat:` selects a minor release. A `!` after the commit type or a `BREAKING CHANGE:` footer selects a major release. When neither appears, a release advances the patch version.

## Fast feedback and release qualification

PRs run the surfaces their diff touches, selected by `scripts/ci-plan.mjs` from [`config/release-surfaces.json`](https://github.com/getopenpost/openpost/blob/main/config/release-surfaces.json). Shared package changes follow declared dependencies to every consumer, and an unknown push base widens checks to every surface. A change limited to repository script tests (`scripts/**/*.test.*`) runs only the unconditional jobs, except package-owned script tests, which still select their package. `main` pushes and the nightly run force the core gates; distributions such as Android and n8n follow the changes since the last published stable release.

CI jobs use `.github/actions/setup` to install the Bun version pinned in `package.json`, restore the Bun download cache and optionally add Go, Node, Playwright Chromium and FFmpeg. With Go it exports `GOCACHE` so scripts with their own cache fallback reuse the restored build cache. Consumers of the canonical frontend artifact start through `needs:` once it exists, so no runner waits idle for another job.

- CI runs formatting, policy and security, lint, type checks, changed-source dead code checks and repository script tests (`bun test ./scripts`) in parallel. `bun run check -- policy` runs the snapshot contract check alongside the read-only policies. The Go quality job runs `bun run check -- go-reachability`.
- Backend tests run across two shards without the race detector on PRs and `main`. The nightly run adds `-race` and coverage and splits top-level tests across four shards through `OPENPOST_GO_TEST_SHARD` (`scripts/go-test-shards.mjs`).
- Component tests run in four Chromium shards beside one unit shard, with a 3-minute inactivity watchdog and a 9-minute hard batch cap that kill hung batches and name unfinished files.
- Core application browser shards run against one prebuilt E2E server binary using Playwright's native `--shard` across six shards (three workers each in CI). `OPENPOST_APP_E2E_SUITE=core` and `handoff` select disjoint suites; omitting the variable runs both locally. The handoff suite also needs the marketing artifact.
- The public-site job builds marketing and documentation in one parallel Turbo run, composes and uploads them, and seals the delivery candidate on `main`. Browser suites use the same artifacts. [Public delivery](public-site-delivery.md) waits for CI to pass, including the independent rebuild proof when selected.

## Release bookkeeping

Automated changelog, README asset and screenshot writes require the configured `openpost-bot` GitHub App. They fail if its credentials or identity are unavailable, rather than falling back to another author.

The post-publication recorder stages the changelog and all consumed tag-pinned fragments in one commit. Recover a failed recording by rerunning that job; its idempotent sweep also removes already-recorded fragments. Avoid separate manual cleanup commits.

Changelog-only and fragment-only pushes to main skip duplicate GitHub CI through path filters. Pull requests still validate those changes. A bookkeeping-only push produces no image for a new release tag. Keep skip-CI markers out of release-record commits so Cloudflare can publish the public changelog. Scheduled README assets remain batched in their own periodic commit.

## Production release

Commit the release work on `main` with Conventional Commit messages, then ship it:

```bash
bun run release -- plan   # optional: changed paths, release surfaces, planned version
bun run release -- ship
```

`ship` (alias `prod`) requires a clean, committed `HEAD`.

1. It validates release notes and checks [fragment coverage](../changes/README.md) for `feat` and `fix` commits since the last published release. It commits any CLI wrapper pin and Android identity changes required by `scripts/release-identities.mjs`.
2. It runs `check:affected` against the last published release and selects targeted Playwright specs or the core application suite when needed. It reuses the [test database setup](testing.md). Run `bun run release -- preflight` to check the inputs, preview identity changes and run those checks without committing or pushing.
3. It pushes that revision to `main`, waits for successful CI on that SHA and checks that the tested image version matches the intended tag. It then pushes the immutable tag and watches the release workflow.
4. It verifies Hosted and waits for publication, changelog recording and all required jobs. Independent n8n, SDK and CLI npm publications can finish later. `ship` reports links for those still running and fails if one has already failed.

When a job fails, `ship` stops and prints the failing step and the tail of its log. For canceled jobs it also reads GitHub annotations, which distinguish a job timeout from an ordinary cancellation. Fix a code failure locally and commit a new candidate. For infrastructure failures, rerun only failed jobs with `gh run rerun <run-id> --failed`, then run `ship` again. An existing remote tag resumes on its original revision even if `origin/main` advanced. Never move a failed release tag to changed code.

`bun run release -- failures <run-id>` prints the same evidence, `bun run release -- watch <run-id>` follows a run, and `bun run release -- status` compares the local SHA, candidate CI run, and public production revision. The `plan` subcommand inventories every path changed since the latest release before anything is written; both release planning and CI fail when a new path has no owner in the release-surface registry. Normal builds use the reviewed Nix documentation snapshot. Refresh it deliberately with `bun scripts/sync-docs-external.mjs --refresh`, review the diff, and commit it.

For everyday changes, [`bun run check:affected`](./testing.md) selects maintained local check/test scopes and prints its omitted gates. Use `--base REV` to keep committed branch changes in that local selection.

Mobile source checks include types, lint, unit tests and generated theme/platform-mark validation. Full mobile `check` retains `expo-doctor` for the build host; a server release does not require upgrading this laptop's iOS compiler. Android packaging and its environment checks remain in CI.

Browser and media CI jobs pin Ubuntu 24.04. Media setup first encodes and probes the required fixture formats and installs FFmpeg only when that check fails.

### Build and promote the candidate

On a `main` push, CI predicts the release version from Git history. It passes the version and full SHA as build arguments to [the Dockerfile](../../deploy/docker/Dockerfile), which sets the OCI labels and Go build values. On native AMD64 and ARM64 runners, [the smoke test](../../scripts/smoke-production-image.sh) checks the labels, `/api/v1/version`, bundled PostgreSQL, FFmpeg and FFprobe, liveness, readiness and container health across a restart. Actions retains the per-architecture SPDX SBOMs, scan reports and digest evidence for 14 days.

CI publishes the tested architecture images and combines their digests into the `sha-<revision>` index. The tag workflow requires successful `main` CI for that exact SHA. It retrieves the index and platform digests, verifies the image labels and creates or reuses a release draft. The notes combine the tagged `CHANGELOG.md` Unreleased section, tagged fragments and verified links to unchanged distributions. Reruns reject a public release, changed notes, unexpected assets or incomplete uploads. They leave the draft intact.

- **Server.** Each Linux runner builds and uploads its binary to the draft with the frontend from the qualifying CI run. The targets are Linux AMD64, macOS ARM64 and Windows AMD64. The v7 importer uses a pure-Go SQLite driver, so macOS and Windows build with `CGO_ENABLED=0`. Keep the matrix, permissions, artifact names and job outputs consistent with `scripts/check-release-workflows.mjs`.
- **CLI and packages.** `scripts/release-distribution-plan.mjs` selects CLI and MCP binaries, the npm CLI wrapper, SDK and n8n by changed inputs. The workflow rechecks the wrapper pin and Android identity. SDK and n8n support manual recovery. For unchanged distributions, the workflow verifies versioned downloads, checksums and npm integrity. It searches past releases without APKs for the last published APK and checks its identity and inputs. Missing or mismatched assets block release. Reuse notes are retained per attempt and checked against the draft at promotion and publication.
- **Android.** When mobile inputs change, `main` CI builds the unsigned APK once and records its SHA-256 digest. The tag workflow verifies the digest, signs and verifies the APK, then uploads it. Missing signing credentials block publication. Keep the mobile input list aligned with shared dependencies. Android has its own `apps/mobile/bun.lock` and changes to the root lock alone do not trigger an Android build.
- **Promotion.** After the server and any required CLI binaries are uploaded, the workflow checks the core draft assets and copies the tested index digest to the release tag and `latest`. A skipped CLI job is valid only when the plan excludes it. Android signing can run in parallel. The signed deployment hook receives the digest and revision. The external deployment hook owns production configuration and mounted-secret checks and automatic rollback to the previous image on readiness failure. Hosted verification requires `/api/v1/ready` to report a healthy database and `/api/v1/version` to match both tag and SHA.
- **Publication.** The final job checks the complete selected asset set, including any required signed APK, and the notes before publishing. The recorder writes the shipped section to `CHANGELOG.md` on `main` as `openpost-bot[bot]` and removes only fragments present in the tag. Later fragments stay for the next release. Failed candidates leave the changelog untouched.

Android qualification keeps Expo clean prebuild and all release ABIs. Pinned `gradle/actions/setup-gradle` manages Gradle state, and React Native discovers `ccache` on PATH for C/C++ compilation. Compiler-cache keys include the mobile lock, platform and NDK generation; logs report cache statistics. Compare cold and warm candidate runs before claiming a compilation speedup. See the [Gradle CI guide](https://docs.gradle.org/current/userguide/github-actions.html) and [React Native build-speed guide](https://reactnative.dev/docs/build-speed).

`CHANGELOG.md` is the release-history source of truth. Add notable work to `Unreleased` while implementing it, either directly or as a `docs/changes/<name>.md` fragment; both feed the generated release notes. Do not edit the public marketing changelog or GitHub release notes separately; both are generated from the canonical file. `bun run check -- changelog` validates the structure before release.

Use `RELEASE_BUMP=minor|major` only to raise the inferred impact for an intentional release boundary. `RELEASE_VERSION=vX.Y.Z` is reserved for an explicit version-line correction or migration. Overrides cannot lower the version required by the commit history.

## Version-line correction

Historical OpenPost tags advanced the patch component for most releases and later reset to `v1.1.0`, even when the releases contained backward-compatible features. The reconstruction classified the Conventional Commit subjects in each `previous tag..tag` cohort, then applied the highest impact in that cohort. Replaying the published releases from the first stable line gives 27 feature-bearing release cohorts and seven patch-only releases after the last feature cohort, with no published breaking change.

The code shipped as `v1.1.22` therefore maps to `v1.27.7`. The versioning and documentation correction was the next patch-only change, `v1.27.8`, but that tag failed preflight before GitHub release creation or deployment. Following the immutable-tag failure policy, `v1.27.9` fixes the clean-checkout check and becomes the first published release on the corrected line. Future releases continue from there using the rules above.

## Failure policy

Never move or reuse a published tag. A failed pre-publication attempt may be rerun against the exact unchanged tag after a transient or infrastructure failure; it reuses the matching draft. If the source or release definition must change, fix forward with a new SemVer tag and leave the failed draft available for diagnosis until a maintainer decides how to handle it. A release is complete only after the workflow succeeds, the GitHub release is public with the exact expected assets, `/api/v1/ready` succeeds, and `/api/v1/version` reports the stable tag and exact tagged source revision.
