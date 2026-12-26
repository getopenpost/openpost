# 0002. Separate edge, beta and stable release channels

- Status: Proposed
- Date: 2026-12-01
- Deciders: (filled in on acceptance)
- Discussion: (issue or pull request link)
- Explanation: [adr-0002-explained.md](adr-0002-explained.md) · Visual: [adr-0002-visual.svg](adr-0002-visual.svg)

## Context

Every `v*` tag reaches every user in one step:

- `release.yml` (`promote-image`) adds both the version tag and `latest` to the verified image digest.
- `deploy-production` deploys the same digest to Hosted.
- `publish-release` marks the GitHub release as `--latest`.

There is no step between "this revision passed CI" and "every self-hosted install that follows `latest` runs it". The release gates are thorough: tag CI runs the full core gates, builds and smoke-tests both architectures, and checks OCI labels, `/api/v1/version` and `/api/v1/ready`. But they run on a fresh install. Nothing exposes a candidate to real installs and real data before it becomes `latest`.

Release frequency follows Hosted. Between 2026-11-30 08:03 and 2026-12-01 15:29 UTC, ten releases (v7.43.3 to v9.0.0) went to `latest`, including the v8 move from SQLite to PostgreSQL, which cannot be undone by starting v7 again. For Hosted, the maintainer can watch, roll forward and repair. A self-hoster who follows `latest`, an Umbrel app, or a copied compose file cannot.

Main CI already builds and pushes per-commit images (`sha-<sha>-<arch>`) for every push to `main`, so candidate images exist before a tag does.

## Decision

We will publish three release channels and only promote to `latest` from stable:

| Channel | Source                             | Image tags                     | GitHub release | Intended for                    |
| ------- | ---------------------------------- | ------------------------------ | -------------- | ------------------------------- |
| edge    | each `main` commit whose CI passed | `edge`, `sha-<sha>`            | none           | maintainer, contributors        |
| beta    | `vX.Y.Z-rc.N` tags                 | `beta`, `vX.Y.Z-rc.N`          | pre-release    | Hosted, testers, early adopters |
| stable  | `vX.Y.Z` tags                      | `latest`, `X`, `X.Y`, `vX.Y.Z` | latest release | self-hosted installs            |

- Release candidates use SemVer pre-release identifiers. Only stable tags move `latest`, `X`, `X.Y` and GitHub's latest release. A pre-release never does. These shared tags and GitHub's latest release only move forward, so a patch for an older line (for example `1.2.1` after `1.3.0`) gets its own tags and `1.2`, but not `latest` or `1`.
- Hosted deploys every release candidate automatically, but never moves to an older version than it runs. Hosted is where a candidate meets real data first, under the maintainer's watch, before it becomes stable. A candidate for an older line, such as an urgent `1.2.1` while Hosted runs a `1.3` candidate, is not deployed to Hosted; Hosted gets that fix from the newer candidate it is backported to (ADR 0004), so it never runs older code against data a newer release has migrated.
- Between candidates, a maintainer can also deploy an edge build to Hosted through a manual dispatch. The build must pass the same gates as tag CI first. This keeps Hosted's cadence in the maintainer's hands without moving any channel that self-hosters follow.
- The same digest moves through the channels. Promotion adds tags to the image that was tested; it never rebuilds.
- The self-hosting documentation recommends `latest` or a pinned `X.Y` for production, and `beta` only for testing.

How candidates are cut, how long they soak and what gates promotion is decided in [ADR 0004](../0004-automate-the-release-cadence/adr-0004-decision.md). The upgrade check that promotion requires is decided in [ADR 0003](../0003-gate-stable-on-an-upgrade-test/adr-0003-decision.md).

## Consequences

- Self-hosters get fewer, better-tested releases. A breaking release reaches them only after it has run on Hosted and on beta installs.
- Hosted keeps a fast cadence, and the maintainer keeps the freedom to ship to Hosted quickly.
- `release.yml`, `scripts/release.mjs` and `scripts/next-release-version.mjs` need pre-release support; `next-release-version.mjs` accepts only stable versions today. The public-site and changelog flow must treat pre-releases as not yet released.
- npm packages (`@getopenpost/cli`, SDK, n8n) need a matching rule: publish pre-releases under the `next` dist-tag, and stable releases under `latest`, which also only moves forward. A stable patch for an older line, such as `1.2.1` after `1.3.0`, is published under the dist-tag `latest-1.2` instead, so `npm install` keeps resolving to the newest stable line.
- Users who follow `latest` today change nothing; they simply receive stable releases only.

## Alternatives considered

- **Long-lived `dev` and `rc` branches.** This separates work in progress from what users run, but every fix must land on several branches and merge back, and the branches drift. Channels built on `main`, tags and short-lived release branches (ADR 0004) give the same separation with less merging.
- **Keep one channel and release less often.** This depends on discipline instead of automation, and gives Hosted the same slower pace.
- **Only document "pin your version".** Pinning helps people who read the documentation. It leaves `latest`, the Umbrel app and copied compose files on every tag.

## Confirmation

- A `vX.Y.Z-rc.N` tag never changes the digest behind `latest`. Check it in the release workflow, and observe it on GHCR after the first release candidate.
- `latest` and `X.Y` move only on stable tags, and always to the digest the candidate was tested with.
- The self-hosting docs state the channels and the recommended tag.
