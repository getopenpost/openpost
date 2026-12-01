# Architecture decision records

OpenPost records consequential technical decisions as architecture decision records (ADRs) in [`docs/adr/`](docs/adr/README.md). An ADR states one decision, the context that forced it, the options that were weighed, and the consequences, so contributors, self-hosters and agents can see what was decided and why without access to private planning.

ADRs complement the existing owners; they do not replace them:

| Owner                                        | Holds                                                             |
| -------------------------------------------- | ----------------------------------------------------------------- |
| `docs/adr/`                                  | Public decisions and their rationale                              |
| `docs/specs/`                                | What to build for a larger change; a spec can implement an ADR    |
| GitHub Issues and pull requests              | Public reports, proposals and the discussion that leads to an ADR |
| Vikunja and the Hindsight bank (`AGENTS.md`) | Private execution state and durable working memory                |

## Three artifacts per ADR

Every ADR lives in its own directory, `docs/adr/NNNN-slug/`, with four files. An ADR is not complete, and cannot be Proposed, until all of them exist and agree with each other.

| Artifact        | Path                                       | Purpose                                                                                               |
| --------------- | ------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| Decision record | `docs/adr/NNNN-slug/adr-NNNN-decision.md`  | The technical decision, for maintainers and contributors                                              |
| Explanation     | `docs/adr/NNNN-slug/adr-NNNN-explained.md` | The same decision in plain language, for self-hosters, users and anyone deciding without reading code |
| Diagram source  | `docs/adr/NNNN-slug/adr-NNNN-visual.mjs`   | The boxes and arrows of the diagram                                                                   |
| Visual          | `docs/adr/NNNN-slug/adr-NNNN-visual.svg`   | The generated diagram of the situation today and after the decision                                   |

- **The explanation** summarizes the decision in one paragraph, explains why it matters, compares the current and proposed situation in a table, walks through the options and trade-offs, defines every technical term it uses, and lists the decisions the maintainer has to make. It links to the record and the visual.
- **The visual** is an SVG diagram with labelled boxes and arrows. Its source, `adr-NNNN-visual.mjs`, is a data module that default-exports the title, subtitle, boxes and arrows of its TODAY and PROPOSED panels and imports nothing. Generate every SVG with `bun scripts/generate-adr-diagrams.mjs`, which owns the layout and drawing; `bun run check -- docs` fails when an SVG no longer matches its source. A Mermaid block or a text description does not count. Check that the SVG renders and is readable before proposing; if it cannot be generated, the ADR stays a draft and the blocker is reported.
- **The record** links to its explanation and visual right under its header.

When a record changes, update its explanation and diagram in the same change.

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

1. **Propose.** Create `docs/adr/NNNN-short-imperative-title/` with the next free number, copy the templates below to `adr-NNNN-decision.md`, `adr-NNNN-explained.md` and `adr-NNNN-visual.mjs` in it, generate `adr-NNNN-visual.svg`, set the status to Proposed, and add it to the index. Link the issue or pull request where it is discussed.
2. **Decide.** A maintainer accepts or rejects it and records who decided and when. Merging a Proposed ADR records the proposal, not the decision.
3. **Implement.** Implementation pull requests reference the ADR. Work that goes beyond its scope needs an update to the ADR or a new one before it merges.
4. **Confirm.** Add links to the changes, checks and observed results under Confirmation. Acceptance is not evidence that the decision is implemented.
5. **Change.** Never rewrite the rationale of an accepted ADR. A changed decision gets a new ADR that supersedes the old one; fix typos and links in place.

Numbers are never reused. The status lives in the document, not in the directory name.

## Templates

### Decision record

```markdown
# NNNN. Short imperative title

- Status: Proposed
- Date: YYYY-MM-DD
- Deciders: (filled in on acceptance)
- Discussion: (issue or pull request link)
- Explanation: (link to adr-NNNN-explained.md) · Visual: (link to adr-NNNN-visual.svg)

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

### Explanation

```markdown
# NNNN explained: short plain-language title

Technical record: (link to adr-NNNN-decision.md) · Diagram: (link to adr-NNNN-visual.svg)

(embed adr-NNNN-visual.svg as an image)

## In one paragraph

What changes and why, without jargon.

## Why this matters

Who notices today's situation and how, with concrete examples.

## Today vs. after this ADR

|     | Today | After this ADR |
| --- | ----- | -------------- |

## The options

Each option in plain words, with the recommended one first.

## Trade-offs

What gets harder or slower, and for whom.

## Terms used

- **Term:** definition.

## Decisions to make

1. The choices the maintainer has to make to accept this ADR.
```

### Diagram source

```js
// Diagram for ADR NNNN. Generate it with: bun scripts/generate-adr-diagrams.mjs
// Placements: today-left, today-right, today-full, proposed-left, proposed-right, proposed-full.
// Coordinates use a 1600x1000 grid. Box styles: neutral, actor, store, good, bad, warn.
// Edge styles: neutral, good, bad.
export default {
  title: "NNNN  Short title",
  subtitle: "Left: how it works today. Right: how it works after this ADR.",
  boxes: [
    { id: "a1", at: "today-left", y: 180, h: 80, lines: ["Today", "first step"], style: "actor" },
    {
      id: "b1",
      at: "today-left",
      y: 330,
      h: 80,
      lines: ["Problem", "what goes wrong"],
      style: "bad",
    },
    {
      id: "a2",
      at: "proposed-left",
      y: 180,
      h: 80,
      lines: ["Proposed", "first step"],
      style: "actor",
    },
    {
      id: "b2",
      at: "proposed-left",
      y: 330,
      h: 80,
      lines: ["Outcome", "what improves"],
      style: "good",
    },
  ],
  edges: [
    { from: "a1", to: "b1", label: "leads to", style: "bad" },
    { from: "a2", to: "b2", label: "leads to", style: "good" },
  ],
};
```

## For agents

Before starting work that matches [When an ADR is required](#when-an-adr-is-required), check `docs/adr/` for an Accepted ADR that covers it. If none does, write a Proposed ADR with the `adr-authoring` skill, including its explanation and generated visual, challenge it with `pushback`, report it, and stop until a maintainer decides. Do not mark an ADR Accepted on a maintainer's behalf, and do not treat a Proposed ADR as authorization.
