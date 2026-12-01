# 0004. Automate the release cadence and promotion to stable

- Status: Proposed
- Date: 2026-12-01
- Deciders: (filled in on acceptance)
- Discussion: (issue or pull request link)
- Explanation: [adr-0004-explained.md](adr-0004-explained.md) · Visual: [adr-0004-visual.svg](adr-0004-visual.svg)

## Context

[ADR 0002](../0002-separate-release-channels/adr-0002-decision.md) separates edge, beta and stable. It does not say when a candidate is cut, how fixes reach it, or when it becomes stable. If those steps are manual, the cadence depends on whoever runs them.

Today a release is one command ([`docs/development/releases.md`](../../development/releases.md)). `bun run release -- ship` validates release inputs, pushes `main`, waits for main CI on that exact revision, computes the next version from Conventional Commit headers (`scripts/next-release-version.mjs`), tags, and lets `release.yml` build, verify, deploy and publish. `AGENTS.md` states that "a request to release authorizes the required commits, pushes, tags, artifact publication, and deployment" without another prompt. Agents can therefore ship to every user as often as they are asked to.

The building blocks are already strong: exact-revision qualification, immutable tags, digest-verified promotion, changelog fragments in `changes/`, and contract checks for the release workflows. What is missing is a rule for how long a candidate waits and what it must survive before reaching stable, and that rule has to run without anyone remembering it.

## Decision

We will run the release cadence from scheduled and event-driven workflows, with people only confirming regressions and handling exceptions.

**Release branches.** A minor release line gets a short-lived branch `release/X.Y`, created from a green `main` revision. `main` stays the only development branch. Release branches receive only cherry-picked fixes, and they are never merged back.

**Cutting a candidate (scheduled).** Every second Monday, a workflow:

1. takes the newest `main` revision whose CI passed;
2. computes the next version with `next-release-version.mjs`;
3. creates `release/X.Y`, or moves it to that revision for a fix-only cycle, then tags and ships the first candidate (`vX.Y.0-rc.1`, or `vX.Y.Z-rc.1` when only fixes landed) through the existing release flow, which publishes the `beta` channel and deploys Hosted.

If there are no `feat`, `fix` or breaking commits since the last stable release, it skips the cycle. A fix-only cycle gets the same soak and gate as any other candidate, so a normal fix never waits for a feature to ship. A maintainer can trigger the same workflow manually.

**Fixes into a candidate.**

1. A fix merges to `main` first.
2. Labelling its pull request `backport` makes a workflow cherry-pick it onto the active `release/X.Y` and open a pull request, which merges automatically when CI passes.
3. Each merge into a release branch tags the next `rc.N`.
4. A backport that contains a migration or a breaking change is refused ([ADR 0005](../0005-introduce-breaking-changes-at-the-start-of-a-cycle/adr-0005-decision.md)).

**Promotion to stable (scheduled).** A daily workflow promotes the newest `rc.N` of the active release line to `vX.Y.0` when every condition holds:

- that `rc.N` has been on beta for at least 7 days;
- no open issue labelled `regression` is linked to this release line;
- the upgrade test ([ADR 0003](../0003-gate-stable-on-an-upgrade-test/adr-0003-decision.md)) passed for the candidate's exact digest;
- the release branch CI is green.

Promotion adds the stable tags to the tested digest (ADR 0002); it never rebuilds. When the conditions do not hold, the workflow reports why and tries again the next day.

**One active release line.** If the next scheduled cut arrives while the active line is still unpromoted, the cut computes the next version as usual. `next-release-version.mjs` counts from the latest stable tag and ignores candidate tags, so:

- **Same version (the usual case).** The workflow moves `release/X.Y` to the newest green `main` revision that contains the source commit of every fix backported to the line, and tags the next `rc.N`. If no green revision contains them all yet, it waits for the next daily run instead of dropping a fix. Candidate numbers never repeat, and the 7-day soak restarts for the new candidate.
- **Higher version** (for example, a breaking commit landed). The workflow closes the old line: it deletes `release/X.Y`, keeps its candidate tags and pre-releases as history marked superseded, and starts `release/X'.Y'` at `rc.1`. Open `regression` issues linked to the old line move to the new line, unless a maintainer confirms that the new candidate no longer contains them, so the promotion gate keeps blocking on them.

An existing tag is never moved or recreated.

**Patch releases.** After promotion, a backported fix that merges into `release/X.Y` ships `vX.Y.Z+1` through the same gate, but without the 7-day soak, for:

- security fixes;
- data-loss fixes;
- crash and startup fixes.

Other fixes wait for the next minor.

**Regression intake.** The bug report template already asks for the OpenPost version as free text. It becomes an issue form with a version field, so an action can label reports filed against a pre-release `regression-candidate` and link them to the release line. A maintainer confirms by relabelling to `regression` or closes the label.

**Agent authority.** `AGENTS.md` changes so that a request to release authorizes shipping a release candidate to beta and Hosted, or deploying an edge build to Hosted. Promotion to stable happens only through the promotion workflow, or through a manual dispatch by a maintainer with a recorded reason.

## Consequences

- Self-hosters get one stable minor release about every two weeks, plus urgent patches, instead of several releases a day.
- Hosted receives every release candidate, and edge builds between candidates whenever the maintainer deploys them ([ADR 0002](../0002-separate-release-channels/adr-0002-decision.md)).
- The maintainer's manual work shrinks to labelling backports and confirming regressions. Cutting, tagging, waiting and promoting are automatic.
- Release tooling needs pre-release and release-branch support, the backport and promotion workflows, and the regression intake. Each can ship separately.
- A normal fix that merges just after a cut waits up to two weeks for the next cut and then at least 7 days on beta: about three weeks, longer when a new candidate restarts the soak. Fixes that qualify as a patch skip both waits.
- A release line with an unresolved regression blocks its own promotion, never the next cut.

## Alternatives considered

- **Long-lived `dev`, `rc` and `main` branches.** They need merges in both directions and drift apart; release branches per minor line avoid both.
- **Manual promotion by the maintainer.** Simpler to build, but it reintroduces the dependency on memory and discipline that this ADR removes.
- **Promote on a fixed date regardless of reports.** Predictable, but it would ship known regressions.
- **Require every open issue to be fixed before stable.** With the current issue volume, no release would ever qualify. `regression` limits the gate to what the candidate broke.

## Confirmation

- Scheduled cut, backport and promotion workflows exist, and the workflow contract check (`bun run check -- workflows`) covers them.
- The promotion workflow refuses a candidate younger than 7 days, one with an open linked `regression`, or one without a green upgrade test for its digest. Each refusal is covered by a test of the promotion script.
- `AGENTS.md` reflects the narrower release authority.
- After two cycles, the GitHub releases page shows stable releases about every two weeks, with pre-releases between them.
