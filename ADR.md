# Architecture decision records

OpenPost records consequential technical decisions as architecture decision records (ADRs) in [`docs/adr/`](docs/adr/README.md). An ADR states one decision, the context that forced it, the options that were weighed, and the consequences, so contributors, self-hosters and agents can see what was decided and why without access to private planning.

ADRs complement the existing owners; they do not replace them:

| Owner                                        | Holds                                                             |
| -------------------------------------------- | ----------------------------------------------------------------- |
| `docs/adr/`                                  | Public decisions and their rationale                              |
| `docs/specs/`                                | What to build for a larger change; a spec can implement an ADR    |
| GitHub Issues and pull requests              | Public reports, proposals and the discussion that leads to an ADR |
| Vikunja and the Hindsight bank (`AGENTS.md`) | Private execution state and durable working memory                |

## When an ADR is required

Write an ADR before implementing a change that:

- removes, rewrites or converts stored data, or cannot be undone by starting the previous release again;
- breaks a self-hosted install: removed or renamed environment variables, configuration, API fields, image behavior or deployment steps;
- changes how OpenPost is versioned, tested for release, released or delivered;
- introduces or moves an architecture boundary, such as a new module seam, a cross-surface contract, or ownership between web, mobile, API, CLI and MCP;
- adds a runtime dependency or external service that self-hosters must run or trust.

An ADR is not needed for bug fixes, features inside existing boundaries, refactors that keep their contracts, documentation, or dependency updates within a major version.

When in doubt, open an issue first. Proposing an ADR is cheap; reversing an unrecorded decision after release is not.

## Lifecycle

| Status             | Meaning                                                             |
| ------------------ | ------------------------------------------------------------------- |
| Proposed           | Open for discussion. Implementation must not depend on it.          |
| Accepted           | Decided by a maintainer. Implementation may start within its scope. |
| Rejected           | Decided against; the record keeps the reasons.                      |
| Superseded by NNNN | Replaced by a later ADR; both stay in place and link to each other. |
| Deprecated         | No longer applies, without a direct successor.                      |

1. **Propose.** Copy the template below to `docs/adr/NNNN-short-imperative-title.md` with the next free number, set the status to Proposed, and add it to the index. Link the issue or pull request where it is discussed.
2. **Decide.** A maintainer accepts or rejects it and records who decided and when. Merging a Proposed ADR records the proposal, not the decision.
3. **Implement.** Implementation pull requests reference the ADR. Work that goes beyond its scope needs an update to the ADR or a new one before it merges.
4. **Confirm.** Add links to the changes, checks and observed results under Confirmation. Acceptance is not evidence that the decision is implemented.
5. **Change.** Never rewrite the rationale of an accepted ADR. A changed decision gets a new ADR that supersedes the old one; fix typos and links in place.

Numbers are never reused. The status lives in the document, not in the filename.

## Template

```markdown
# NNNN. Short imperative title

- Status: Proposed
- Date: YYYY-MM-DD
- Deciders: (filled in on acceptance)
- Discussion: (issue or pull request link)

## Context

The forces at play: the problem, the facts from the current code and operations, and the constraints. Link sources.

## Decision

What we will do, stated as a decision ("We will ..."). Include scope and what is explicitly out of scope.

## Consequences

What becomes easier and harder, for whom: maintainers, contributors, Hosted, self-hosters, agents. Include migration and rollback needs.

## Alternatives considered

Each option with the reason it was not chosen.

## Confirmation

How we will know the decision holds: tests, CI gates, checks or observations, and links to the evidence once it exists.
```

## For agents

Before starting work that matches [When an ADR is required](#when-an-adr-is-required), check `docs/adr/` for an Accepted ADR that covers it. If none does, write a Proposed ADR with the `adr-authoring`, `pushback` and `ai-debt-detector` skills, report it, and stop until a maintainer decides. Do not mark an ADR Accepted on a maintainer's behalf, and do not treat a Proposed ADR as authorization.
