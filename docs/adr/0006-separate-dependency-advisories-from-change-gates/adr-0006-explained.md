# 0006 explained: a security warning about someone else's code should not stop everyone's work

Technical record: [adr-0006-decision.md](adr-0006-decision.md) · Diagram: [adr-0006-visual.svg](adr-0006-visual.svg)

![How dependency warnings block work today and after this ADR](adr-0006-visual.svg)

## In one paragraph

OpenPost is built on hundreds of open-source packages written by other people. A security check compares those packages against a public list of known problems. Today, as soon as a new problem is added to that list, the check fails for every change anyone proposes, and new versions cannot be released, even when nobody touched anything. This proposal moves the check to where it helps. A change only fails if it brings in a package with a known problem. New warnings about packages already in use open a to-do item and an automatic update instead. A version can still only become stable once the serious problems are fixed or explicitly accepted.

## Why this matters

On 1 December 2026, the latest OpenPost code was saved at 15:30 UTC. Between 18:12 and 19:27, three new security warnings were published for packages it already used. At 21:32 the very same code, unchanged, failed its checks. From that moment:

- every proposed change that ran the check failed, including one that only changed documentation;
- no new version could be released, not even an urgent fix for something unrelated;
- nothing proposed the package updates automatically, so the checks stayed red until someone noticed and fixed it by hand.

When checks fail for reasons outside your control, people learn to ignore failing checks. That is more dangerous than the warning itself.

## Today vs. after this ADR

|                                           | Today                                 | After this ADR                                             |
| ----------------------------------------- | ------------------------------------- | ---------------------------------------------------------- |
| New warning about a package already used  | Every change and every release fails  | A to-do item and an automatic update are opened            |
| Change that adds a package with a warning | Fails                                 | Still fails                                                |
| Releasing a test version                  | Blocked                               | Allowed                                                    |
| Making a version stable                   | Blocked by any warning                | Blocked by serious warnings that are not fixed or accepted |
| Automatic package updates                 | Only for Docker images and CI actions | Also for the npm and Go packages the app uses              |
| Accepting a warning that does not apply   | A list with reasons                   | The same list, plus a date to review each new acceptance   |

## The options

1. **Check each moment for what matters then (recommended).** Changes are judged on what they change, the daily check reports new warnings, and stable releases must be clean.
2. **Keep failing everything on any new warning.** Forces quick action, but blocks mostly the people who cannot fix it.
3. **Only report warnings, never block.** Nothing would stop a known problem from reaching a stable release.
4. **Freeze the list of warnings.** Results become predictable, but new problems are noticed late or never.

## Trade-offs

- Someone still has to handle the daily to-do item and the update proposals. Until then, a serious warning blocks the next stable release, which is where the pressure belongs.
- The security check is split into two parts, and the nightly run gets a small reporter. The existing lists of accepted warnings stay as they are.

## Terms used

- **Dependency / package:** code written by others that OpenPost uses, such as `ws` for websockets or `tar` for archives.
- **Advisory:** a public warning that a specific version of a package has a security problem, with an ID such as `GHSA-37g9-w4hg-h9qr`.
- **Audit:** a check that compares the packages in use against the published advisories.
- **Lockfile (`bun.lock`, `go.sum`):** the file that records the exact package versions OpenPost uses.
- **Admission:** an accepted advisory that does not apply to OpenPost, recorded with the reason why.
- **Dependabot:** a GitHub service that opens update proposals for outdated or vulnerable packages.
- **Stable promotion:** turning a tested test version into the stable release, see ADR 0004.

## Decisions to make

1. Accept the three checkpoints: changes, a daily report, and stable promotion.
2. Accept that only high and critical advisories block stable promotion, with moderate and low ones listed in the release notes.
3. Agree to enable Dependabot security updates for npm and Go.
