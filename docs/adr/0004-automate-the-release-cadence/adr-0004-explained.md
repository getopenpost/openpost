# 0004 explained: a steady release rhythm that runs by itself

Technical record: [adr-0004-decision.md](adr-0004-decision.md) · Diagram: [adr-0004-visual.svg](adr-0004-visual.svg)

![How releases happen today and after this ADR](adr-0004-visual.svg)

## In one paragraph

Today a new version is published whenever someone, often an AI agent, is asked to release. There is no waiting period and no check for problems reported on a test version. This proposal sets a fixed rhythm that runs automatically. Every two weeks a test version is prepared. Fixes are added to it by labelling them. Every day, a check decides whether the test version has been out for a week without known new problems and has passed the upgrade test. If so, it becomes the new stable version. The maintainer only has to confirm which bug reports are real new problems.

## Why this matters

- **The rhythm depends on who asks.** An agent may publish to everyone as often as it is asked to.
- **Nothing waits for feedback.** A version becomes `latest` before anyone has had time to report a problem with it.
- **Manual rules are forgotten.** Rules that depend on people remembering them break first when things get busy. Rules that run automatically keep working.

## Today vs. after this ADR

|                                            | Today                        | After this ADR                                                                |
| ------------------------------------------ | ---------------------------- | ----------------------------------------------------------------------------- |
| When a test version is made                | No separate test versions    | Every second Monday, when a feature, fix or breaking change landed            |
| How fixes reach a test version             | Not applicable               | Label the fix; a bot copies it over                                           |
| When a version becomes stable              | Immediately when tagged      | After at least 7 days on beta, no confirmed new problems, upgrade test passed |
| Urgent fixes after a stable release        | A new release like any other | A small patch release for security, data-loss or crash fixes                  |
| What an agent may do when asked to release | Publish to everyone          | Publish a test version or update Hosted; stable goes through the gate         |
| Maintainer's job                           | Run and watch every release  | Label fixes, confirm new problems, override with a reason if needed           |

## The options

1. **A scheduled, automatic rhythm (recommended).** Schedules and labels do the work; people only make judgment calls.
2. **Separate long-lived development and test branches.** Fixes must be copied in both directions, and the branches drift apart.
3. **The maintainer promotes versions by hand.** Simpler to build, but depends on memory and discipline again.
4. **Release on a fixed date no matter what.** Predictable, but would ship known problems.
5. **Wait until every open issue is fixed.** With the current number of issues, nothing would ever ship.

## Trade-offs

- A normal fix can take about three weeks to reach stable: up to two weeks until the next test version, then at least a week on beta. Urgent fixes still go out quickly as patch releases.
- A test version with a confirmed new problem stays on beta until it is fixed. It never blocks the next cycle.
- The release tools need new automatic jobs: preparing test versions, copying fixes, checking and promoting. Each can be built separately.

## Terms used

- **Release branch (`release/X.Y`):** a short-lived copy of the code for one series of versions, which only receives fixes.
- **Backport:** copying a fix from the main code into a release branch.
- **Cherry-pick:** the Git command that copies a single change from one branch to another.
- **Soak:** time a version spends on beta so problems can surface.
- **Regression:** something that worked before and broke in the new version.
- **Promotion:** turning a tested release candidate into the stable version, without rebuilding it.
- **Patch release:** a small release, for example `9.2.1`, that only contains fixes. Urgent fixes ship in one straight away; ordinary fixes wait for the next scheduled cycle.
- **Cron / scheduled workflow:** an automatic job that runs at set times.

## Decisions to make

1. Accept the two-week rhythm and the 7-day minimum on beta, or choose other periods.
2. Choose which fixes count as urgent enough for a patch release.
3. Accept that agents can no longer publish to stable directly.
4. Agree to confirm or dismiss reports labelled `regression-candidate`.
