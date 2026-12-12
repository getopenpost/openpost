# ADR Formats

Follow repository templates before selecting a bundled format.

Choose the least complex structure that adequately captures the decision and its governance requirements.

## Selection

| Decision characteristics | Format |
|---|---|
| Focused decision with straightforward rationale | Nygard |
| Multiple alternatives and material trade-offs | MADR |
| Procurement or build-versus-buy | Business Case |
| Extensive governance or regulatory requirements | Extended governance ADR |
| Measurable quality constraints | MADR with confirmation record |
| Executive decision requiring concise presentation | Decision-first ADR |

Use Nygard as the lightweight default. Use MADR when explicit option analysis materially improves the record.

Do not introduce a specialized format solely because one exists.

## Required information

Every ADR must establish, using local headings where applicable:

- Decision identity and lifecycle status.
- Problem, context, requirements, and constraints.
- Decision and applicable scope.
- Rationale and material consequences.
- Relevant alternatives.
- Decision authority where known.
- Related decisions and confirmation requirements where applicable.

## Authoring guidance

### Context

Describe the conditions that make a decision necessary.

Capture requirements, limitations, assumptions, and relevant environmental factors.

Do not describe the selected solution as though it were the original problem.

### Alternatives

Record credible alternatives and their material trade-offs.

Distinguish historically considered options from alternatives introduced during retrospective analysis.

Do not fabricate rejected options to make the decision appear rigorous.

### Decision

Use an unambiguous statement identifying the selected direction and its boundary.

A proposed direction must not be written as an established commitment.

### Consequences

Describe positive and negative outcomes, including operational burden, maintenance, dependencies, switching costs, and residual risks.

Distinguish expected benefits from observed results.

### Confirmation

Identify how consequential claims can be checked.

Link to implementation evidence and fitness-function records instead of embedding operational runbooks.

## Extended formats

For procurement, add evaluation criteria, cost assumptions, licensing, supplier dependency, and exit costs.

For governance-heavy decisions, add stakeholders, explicit approval authority, applicable requirements, risk acceptance, and review obligations.

For quality-driven decisions, add observable characteristics, acceptance conditions, and confirmation mechanisms.

For executive review, place the recommendation and decision implications before detailed analysis.

## Naming

When no local convention exists:

NNNN-imperative-decision-title.md

Example:

0042-isolate-tenant-data.md

Keep identifiers stable. Store lifecycle status in the record rather than the filename.

## References

- Nygard ADR format: https://thinkrelevance.com/blog/2011/11/15/documenting-architecture-decisions
- MADR: https://adr.github.io/madr/
- ADR community repository: https://github.com/architecture-decision-record/architecture-decision-record