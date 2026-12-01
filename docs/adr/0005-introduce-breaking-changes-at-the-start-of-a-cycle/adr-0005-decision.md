# 0005. Introduce breaking changes and destructive migrations at the start of a cycle

- Status: Proposed
- Date: 2026-12-01
- Deciders: (filled in on acceptance)
- Discussion: (issue or pull request link)
- Explanation: [adr-0005-explained.md](adr-0005-explained.md) · Visual: [adr-0005-visual.svg](adr-0005-visual.svg)

## Context

Some changes cannot be taken back by starting the previous release:

- migrations that convert or drop data;
- removed environment variables;
- changed image behavior.

v8 was such a change, and its upgrade notes are honest about it: "starting v7 again does not undo the move to PostgreSQL". The v8 upgrade is also careful. It stops without changing anything when it meets data it cannot convert, and it names the rows to repair.

What was missing was time and notice. The v8 spec was committed on 2026-11-29 at 22:15 UTC, and v8.0.2 was `latest` about 13 hours later. v9.0.0 followed the next day. Self-hosters learned about it from release notes after `latest` had moved. Conventional Commits already mark breaking changes (`!` or a `BREAKING CHANGE` footer), and `next-release-version.mjs` turns them into a major version. Nothing gives such a change more exposure than any other commit.

## Decision

We will treat breaking changes and destructive migrations as their own class of change:

1. **ADR first.** A breaking change or destructive migration needs an Accepted ADR ([ADR 0001](../0001-record-architecture-decisions/adr-0001-decision.md)) that states:
   - what breaks and for whom;
   - the upgrade path;
   - what the upgrade refuses, and why;
   - how to recover from a failed upgrade.
2. **Announce before landing.** Changes that remove something self-hosters configure need at least one stable release of advance notice:
   - environment variables;
   - configuration keys;
   - API fields;
   - deployment steps.

   That stable release logs a deprecation warning at start-up and carries a notice in its release notes.

3. **Land at the start of a cycle.** Breaking commits and destructive migrations merge to `main` only before the scheduled cut, so they enter beta as `rc.1` and get the full soak ([ADR 0004](../0004-automate-the-release-cadence/adr-0004-decision.md)). The backport workflow refuses them, so they never enter a release branch as a fix.
4. **Upgrade notes are required.** A pull request that adds a migration or a breaking commit must add a `changes/` fragment with an upgrade section, including the backup step. CI enforces this the same way it enforces changelog fragments for `feat` and `fix`.
5. **Guards stay.** Upgrades keep stopping before any change when preconditions fail, as v8 does. Each guard gets an expected-failure case in the upgrade test ([ADR 0003](../0003-gate-stable-on-an-upgrade-test/adr-0003-decision.md)).
6. **One major per cycle.** A release line contains at most one major version bump. Two majors within one cycle merge into one.

## Consequences

- Self-hosters see breaking changes coming: in an ADR, in a deprecation warning, and on beta before stable.
- Breaking work needs planning around the cut date. Non-breaking work is unaffected.
- The CI check for upgrade notes needs a reliable signal for "adds a migration": new files under `apps/server/internal/database/schema/`, or a breaking commit header or footer.
- Major versions become rarer and more meaningful.

## Alternatives considered

- **Rely on release notes alone.** They arrive when the change already ships, which is too late for anyone following `latest`.
- **Forbid destructive migrations.** Unrealistic for a product that is still changing its storage; the v8 move to PostgreSQL removed real complexity.
- **Long-term support for the previous major.** Gives self-hosters time, but needs backports to two lines and is more than one maintainer should carry now. Revisit when there are more maintainers.

## Confirmation

- The backport workflow refuses migrations and breaking commits, covered by a test.
- CI fails a pull request with a new migration or a breaking commit but no upgrade section in `changes/`.
- The next breaking change has an Accepted ADR, a deprecation release where applicable, and enters beta as `rc.1`.
