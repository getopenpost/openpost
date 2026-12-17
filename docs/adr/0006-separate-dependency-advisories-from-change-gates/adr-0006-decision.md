# 0006. Separate dependency advisories from change gates

- Status: Proposed
- Date: 2026-12-02
- Deciders: (filled in on acceptance)
- Discussion: (issue or pull request link)
- Explanation: [adr-0006-explained.md](adr-0006-explained.md) · Visual: [adr-0006-visual.svg](adr-0006-visual.svg)

## Context

`scripts/security-check.sh` runs `govulncheck` on the Go modules and `scripts/bun-audit.sh` on the npm graph. Both compare the locked dependencies against a public advisory database. Known advisories that do not apply are admitted with a reason: two Go advisories in `security-check.sh`, 24 GHSA identifiers in `bun-audit.sh`, and reviewed dependency graphs in `scripts/check-security-admissions.mjs`.

`scripts/ci-plan.mjs` runs the check on pull requests that touch application code, packages or the lockfile. Tags and nightly runs always force it, and `release ship` waits for green `main` CI on the exact revision.

The check answers "does the tree have a known advisory today?", not "does this change introduce one?". The result therefore changes without any change to the repository:

- `main` at `1be51b8a0` was committed on 2026-12-01 at 15:30 UTC; `bun.lock` last changed at 13:24.
- Between 18:12 and 19:27 UTC, three advisories were published for locked dependencies: `ws` 8.21.1 ([GHSA-37g9-w4hg-h9qr](https://github.com/advisories/GHSA-37g9-w4hg-h9qr), high), `tar` 7.5.22 ([GHSA-25mm-r35j-6hgm](https://github.com/advisories/GHSA-25mm-r35j-6hgm), high) and `terser` 5.51.2 ([GHSA-6jpm-p5cq-9q44](https://github.com/advisories/GHSA-6jpm-p5cq-9q44), moderate).
- At 21:32 the same commit failed "Format, policy and security", and "Release Candidate" with it. Every pull request that runs the check failed too, including documentation-only changes, until someone updates the dependencies.

While `main` is red this way, contributors cannot get a green pull request through work they control, and `release ship` cannot qualify any candidate, including an unrelated urgent fix. Dependabot covers Docker and GitHub Actions only, so nothing proposes the dependency update automatically.

## Decision

We will check dependency advisories at three points, each answering the question that matters there:

| When                                                                                     | Check                                | Fails when                                                                                                                                                                               |
| ---------------------------------------------------------------------------------------- | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pull request                                                                             | Advisory audit of the change         | The pull request changes `bun.lock`, `go.mod` or `go.sum` and the changed dependencies carry an unadmitted advisory. A new advisory for an unchanged dependency is reported, not failed. |
| Daily on `main`                                                                          | Full advisory audit                  | Never. A new unadmitted advisory opens or updates one issue labelled `security` with the affected packages, and Dependabot security updates for npm and Go open the fix pull requests.   |
| Stable promotion ([ADR 0004](../0004-automate-the-release-cadence/adr-0004-decision.md)) | Full advisory audit of the candidate | An unadmitted high or critical advisory applies to the candidate. Moderate and low ones are listed in the release notes.                                                                 |

- The existing admission lists stay the one place to accept an advisory. Each admission records its reason, and a new one also records a review date, after which the daily audit reports it as expired.
- Release candidates, Hosted deployments of candidates and edge builds are not blocked by advisories; stable promotion is. An urgent security fix ships through the urgent patch path of ADR 0004.
- The pull request gate keeps running `govulncheck` reachability analysis when Go code changes, because a code change can make an existing advisory reachable.

## Consequences

- An advisory published overnight no longer turns every open pull request and `main` red. Contributors are blocked only by what their change does.
- A vulnerable version still never becomes stable without an explicit admission.
- Someone has to act on the daily issue and the Dependabot pull requests; until then, the advisory blocks the next stable promotion, which is the intended pressure point.
- `security-check.sh` splits into a change audit and a full audit, and the nightly run gets an issue reporter. The admission lists and their scripts stay as they are.
- `.github/dependabot.yml` gains the `npm` and `gomod` ecosystems with security updates enabled.

## Alternatives considered

- **Keep failing every run on any new advisory.** It forces quick action, but the people it blocks are mostly contributors who cannot update dependencies or admit advisories. It also trains everyone to read red as "not my fault", which hides real failures.
- **Make the check advisory-only everywhere.** Nothing would stop a known vulnerable version from reaching stable.
- **Pin the advisory database.** Results become reproducible, but new advisories are found late or never, which defeats the purpose of the check.

## Confirmation

- A pull request that changes no dependency stays green when a new advisory is published for an existing one; the same advisory opens or updates the daily `security` issue.
- A pull request that adds a dependency with an unadmitted advisory fails.
- The promotion workflow of ADR 0004 refuses a candidate with an unadmitted high or critical advisory, covered by a test.
- `.github/dependabot.yml` lists `npm` and `gomod`.
