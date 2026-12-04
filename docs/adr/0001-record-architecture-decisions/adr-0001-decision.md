# 0001. Record architecture decisions

- Status: Proposed
- Date: 2026-12-01
- Deciders: (filled in on acceptance)
- Discussion: (issue or pull request link)
- Explanation: [adr-0001-explained.md](adr-0001-explained.md) · Visual: [adr-0001-visual.svg](adr-0001-visual.svg)

## Context

OpenPost makes decisions that change how it is built, upgraded and released at a fast pace. The reasoning behind them is recorded, but not as decisions that can be found, questioned and checked:

- GitHub Issues and pull requests own work in progress, specs under discussion, priorities and execution state (`AGENTS.md`). The discussion is public, but the outcome is spread across comments, is not versioned with the code that implements it, and closes with the issue.
- `PRODUCT.md` owns durable product terms and scope. It says what OpenPost is, not which technical alternatives were weighed for a change.
- `docs/specs/` holds detailed specs for larger changes. [`v8-postgres.md`](../../specs/v8-postgres.md), for example, sets goals, non-goals and a "zero-touch upgrade for v7 self-hosters" requirement. Specs describe what to build; they do not record which alternatives were rejected, who decided, or how the decision is confirmed after release.
- `docs/research/` holds measured investigations, such as the CI delivery design of 2026-10-29, with decision tables that are internal working notes rather than decisions.

Contributors can only infer decisions from commits and release notes, usually after they have shipped. Between 2026-11-30 08:03 and 2026-12-01 15:29 UTC, OpenPost published ten releases, v7.43.3 through v9.0.0, including two major versions, one of which replaced SQLite with PostgreSQL; v8.0.0 and v8.0.1 were tagged but never published. A contributor or self-hoster had no place to read, question or plan for those decisions before they reached `latest`.

Agents do most of the implementation. `AGENTS.md` tells them to commit directly to `main`, and treats a request to release as authorization for tags, publication and deployment. Without a recorded decision to check against, an agent can only follow the most recent instruction, not the intent behind earlier ones.

## Decision

We will record consequential technical decisions as ADRs in `docs/adr/`, following the process in [`ADR.md`](../../../ADR.md):

- an ADR is required before changes to stored data that cannot be undone, breaking self-hosted changes, release and delivery process changes, architecture boundaries, and new runtime dependencies;
- every ADR has three artifacts: the technical record, a plain-language explanation for readers who do not read code, and a generated diagram of the situation before and after;
- ADRs use the lifecycle Proposed → Accepted or Rejected, later Superseded or Deprecated, with a maintainer as the decider;
- `AGENTS.md` and the `agent-workflow` skill route that work through `ADR.md`, and agents stop at a Proposed ADR until a maintainer decides.

GitHub Issues, `PRODUCT.md`, specs and research keep their current roles. An ADR links the issue where it is discussed and the spec that implements it, and a spec links the ADR it implements.

## Consequences

- Contributors and self-hosters can see upcoming breaking changes and release-process decisions, and discuss them before they ship.
- Agents get a stable, reviewable record to check work against, instead of only the latest prompt.
- Consequential changes take one extra step before implementation. Changes outside the required list keep the current flow.
- Existing decisions are not back-filled. Earlier choices get an ADR only when they are revisited.

## Alternatives considered

- **Use `docs/specs/` for decisions.** Specs are long and describe a build; they change as the build progresses. Mixing decision records into them makes it hard to see what was decided, when, and what was rejected.
- **Keep decisions in GitHub Issues.** Good for discussion and already where work is tracked, but the outcome is spread across comments, is not versioned with the code that implements it, and is hard to find once the issue is closed. An ADR records the outcome and links back to the issue.

## Confirmation

- `ADR.md` and `docs/adr/README.md` exist, and `AGENTS.md` routes ADR-worthy work to them.
- The next change that matches the required list lands with an Accepted ADR before its implementation merges.
