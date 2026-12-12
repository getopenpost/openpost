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

**Candidates and their target version.** A release candidate is tagged `vA.B.C-rc.N` and targets exactly one stable version, `vA.B.C`. Promotion gives a candidate its own target version, never another one. Versions come from `next-release-version.mjs`, which counts from the latest stable tag. The next `rc.N` for a target version is always one higher than the highest existing candidate tag for that version, superseded ones included, so a tag is never reused.

**Release branches.** Each release line has a short-lived branch `release/X.Y`, created from a green `main` revision. `main` stays the only development branch. Release branches receive only cherry-picked fixes and are never merged back. There is one scheduled candidate at a time; an urgent patch candidate (below) can run alongside it.

**Cutting a candidate (scheduled).** Every second Monday, a workflow takes the newest `main` revision whose CI passed and computes the next version:

- **Minor or major** (a `feat` or breaking commit landed): it creates `release/X.Y` and tags `vX.Y.0-rc.1`.
- **Patch** (only `fix` commits landed): it moves the current `release/X.Y` to that revision and tags `vX.Y.Z-rc.1`. This is safe because `main` then holds nothing beyond fixes since the last stable release.
- **Nothing to release** (no `feat`, `fix` or breaking commits since the last stable release): it skips the cycle.

The candidate ships through the existing release flow, which publishes the `beta` channel and deploys Hosted. A maintainer can trigger the same workflow manually.

**Fixes into a candidate.**

1. A fix merges to `main` first.
2. Labelling its pull request `backport` makes a workflow cherry-pick it onto the scheduled candidate's `release/X.Y` and open a pull request, which merges automatically when CI passes.
3. Each merge into a release branch tags the next `rc.N` for the same target version.
4. A backport that contains a migration or a breaking change is refused ([ADR 0005](../0005-introduce-breaking-changes-at-the-start-of-a-cycle/adr-0005-decision.md)).

**Promotion to stable (scheduled).** A daily workflow promotes the newest `rc.N` of each open candidate to its target version when every condition holds:

- that `rc.N` has been on beta for at least 7 days, except for an urgent patch (below);
- no open issue labelled `regression` is linked to this candidate;
- the upgrade test ([ADR 0003](../0003-gate-stable-on-an-upgrade-test/adr-0003-decision.md)) passed for the candidate's exact digest;
- the release branch CI is green;
- the candidate contains every urgent fix that is in a stable release at promotion time, including fixes that were already stable when it was cut.

Promotion adds the stable tags to the tested digest (ADR 0002); it never rebuilds. A shared tag (`latest`, `X`, `X.Y`) only ever moves forward: promoting `1.2.1` after `1.3.0` adds `v1.2.1` and `1.2`, but leaves `latest` and `1` on `1.3.0`. When the conditions do not hold, the workflow reports why and tries again the next day.

**Replacing an unpromoted candidate.** If the next scheduled cut arrives while the scheduled candidate is still unpromoted, the cut computes the next version as usual:

- **Same target version (the usual case).** The workflow moves `release/X.Y` to the newest green `main` revision that contains the source commit of every fix backported to the candidate, and tags the next `rc.N`. If no green revision contains them all yet, it waits for the next daily run instead of dropping a fix. The 7-day soak restarts for the new `rc.N`.
- **Higher target version** (for example, a breaking commit landed). The workflow supersedes the old candidate: it keeps its tags and pre-releases as history marked superseded, deletes its branch if the new line uses another `release/X.Y`, and cuts `rc.1` for the new target. Open `regression` issues linked to the old candidate move to the new one, unless a maintainer confirms that the new candidate no longer contains them, so the promotion gate keeps blocking on them.

An existing tag is never moved or recreated.

**Ordinary and urgent fixes.** An ordinary fix ships with the next scheduled cycle: as part of a minor or major candidate, or as a patch candidate when only fixes landed. An urgent fix (a security, data-loss, crash or startup fix) does not wait: after it is backported to the latest stable line, the workflow tags a patch candidate `vX.Y.Z-rc.1` at once, and that candidate is promoted without the 7-day soak once the other conditions hold. An urgent patch never replaces an unpromoted minor or major candidate; it is cut from the latest stable line, and its fix is backported to the scheduled candidate as well. If the scheduled candidate is itself a patch on that line, the urgent fix goes into it as the next `rc.N` instead, and that candidate is promoted without the 7-day soak, so two candidates never target the same version.

**Regression intake.** The bug report template already asks for the OpenPost version as free text. It becomes an issue form with a version field, so an action can label reports filed against a pre-release `regression-candidate` and link them to that candidate. A maintainer confirms by relabelling to `regression` or closes the label.

**Agent authority.** `AGENTS.md` changes so that a request to release authorizes shipping a release candidate to beta and Hosted, or deploying an edge build to Hosted. Promotion to stable happens only through the promotion workflow, or through a manual dispatch by a maintainer with a recorded reason.

## Consequences

- Self-hosters get at most one scheduled stable release about every two weeks (a minor or major, or a patch when only fixes landed), plus urgent patches, instead of several releases a day.
- Hosted receives every release candidate, and edge builds between candidates whenever the maintainer deploys them ([ADR 0002](../0002-separate-release-channels/adr-0002-decision.md)).
- The maintainer's manual work shrinks to labelling backports and confirming regressions. Cutting, tagging, waiting and promoting are automatic.
- Release tooling needs pre-release and release-branch support, the backport and promotion workflows, and the regression intake. Each can ship separately.
- A normal fix that merges just after a cut waits up to two weeks for the next cut and then at least 7 days on beta: about three weeks, longer when a new candidate restarts the soak. Urgent fixes skip both waits.
- A candidate with an unresolved regression blocks its own promotion, never the next cut.

## Alternatives considered

- **Long-lived `dev`, `rc` and `main` branches.** They need merges in both directions and drift apart; release branches per minor line avoid both.
- **Manual promotion by the maintainer.** Simpler to build, but it reintroduces the dependency on memory and discipline that this ADR removes.
- **Promote on a fixed date regardless of reports.** Predictable, but it would ship known regressions.
- **Require every open issue to be fixed before stable.** With the current issue volume, no release would ever qualify. `regression` limits the gate to what the candidate broke.

## Confirmation

- Scheduled cut, backport and promotion workflows exist, and the workflow contract check (`bun run check -- workflows`) covers them.
- The promotion workflow refuses an ordinary candidate younger than 7 days, any candidate with an open linked `regression` or without a green upgrade test for its digest, any promotion to a version other than the candidate's target, and any candidate that lacks an urgent fix that is in a stable release at promotion time. It never moves a shared tag backward or reuses a candidate tag. Each refusal is covered by a test of the promotion script.
- `AGENTS.md` reflects the narrower release authority.
- After two cycles, the GitHub releases page shows stable releases about every two weeks, with pre-releases between them.
