---
name: adr-authoring
description: Create, review, maintain, and supersede Architecture Decision Records (ADRs). Apply to consequential technical decisions, architectural constraints, technology selection, decision rationale, trade-off analysis, decision governance, and fitness-function confirmation. Preserve repository conventions, decision authority, historical rationale, and traceability between architectural decisions and implementation evidence. Exclude routine implementation details and system-wide architecture design unless documenting a specific decision.
---

# ADR Authoring

Preserve architectural reasoning as durable, traceable, and reviewable decisions.

## 1. Repository context

Before creating or modifying an ADR, inspect available:

- Repository instructions and contribution policies.
- ADR directory, index, templates, and recent records.
- Relevant requirements, architecture documents, and existing decisions.
- Approval, numbering, amendment, and lifecycle conventions.

Follow local conventions over bundled defaults.

Never relocate, renumber, rename, or restructure existing records without justification and authorization.

Identify conflicting, overlapping, superseded, or dependent decisions before drafting.

If no convention exists, use `references/project-setup-guide.md`.

## 2. Decision eligibility

Create an ADR when a decision materially affects:

- Architecture, system boundaries, or external contracts.
- Security, privacy, reliability, or data integrity.
- Technology dependencies or operational responsibilities.
- Long-term maintenance, scalability, cost, or reversibility.
- Constraints governing future implementation.

Avoid ADRs for routine implementation details already governed by existing decisions.

Record one coherent decision per ADR. Split independently reversible decisions when practical.

## 3. Decision integrity

Distinguish:

- **Proposal:** Recommended direction awaiting approval.
- **Decision:** Authorized choice with explicit scope.
- **Implementation:** Work performed to realize the decision.
- **Evidence:** Observed results supporting or contradicting its intended outcome.

Never infer approval from implementation, discussion, testing, or recommendation.

Never invent decision dates, authorities, historical alternatives, rationale, or validation results.

For retrospective ADRs, distinguish documented history from reconstructed rationale.

An approved experiment does not authorize production adoption.

## 4. Authoring protocol

Capture decision-relevant information:

- Stable identifier, title, status, date, and decision authority.
- Context, problem, requirements, constraints, and assumptions.
- Credible alternatives and material trade-offs.
- Explicit decision, rationale, scope, and exclusions.
- Positive and negative consequences.
- Dependencies, accepted risks, and follow-up obligations.
- Confirmation criteria, evidence links, and review triggers.

Document why the decision was made, not merely what was selected.

Distinguish actual considered alternatives from newly identified alternatives.

Scale detail to decision impact, complexity, uncertainty, and reversibility.

Use the repository template first. Otherwise, use:

- `templates/adr-nygard.md` for focused decisions.
- `templates/adr-madr.md` for structured option analysis.
- `references/adr-format.md` for specialized formats.

## 5. Lifecycle governance

Follow repository lifecycle and amendment policies.

Fallback lifecycle:

Proposed → Accepted | Rejected

Accepted → Deprecated | Superseded

Acceptance requires evidence of applicable decision authority.

Preserve accepted rationale and historical context. Record changed decisions through linked successors unless local policy permits attributable amendments.

Maintain stable identifiers, semantic links, rejection reasons, and index consistency.

Do not silently resolve conflicting accepted decisions.

For lifecycle changes, read `references/adr-lifecycle.md`.

## 6. Confirmation and fitness functions

Translate consequential architectural claims into observable confirmation criteria where practical.

Maintain the trace:

ADR → Architectural characteristic → Confirmation mechanism → Observed evidence → Decision review

Prefer automated checks for deterministic constraints. Use structured human review where judgment is necessary.

For fitness-function design or review, read `references/fitness-functions.md` and use `templates/fitness-function-record.md`.

Do not treat planned checks, passing proxies, incomplete samples, or missing results as proof of compliance.

Keep executable checks and raw evidence in their owning systems.

## 7. Reference routing

Load additional material only when required:

- New decision log: `references/project-setup-guide.md`
- Template selection: `references/adr-format.md`
- Lifecycle or amendment: `references/adr-lifecycle.md`
- Substantial decision review: `references/decision-sustainability.md`
- Confirmation design: `references/fitness-functions.md`
- Existing artifact pyramid: `references/adr-to-pyramid-mapping.md`
- Provenance or attribution: `references/source-index.md`

Do not load evaluation fixtures during normal authoring.

## 8. Completion

Verify that:

- The decision and its authority are accurately represented.
- Rationale and trade-offs remain understandable without the original authors.
- Assumptions, risks, and unresolved questions are visible.
- Existing architectural decisions and history are preserved.
- References, identifiers, statuses, and index entries are consistent.
- Planned validation and observed evidence remain distinct.

Report created or modified records, material conflicts, approval gaps, and remaining validation requirements.

Do not perform implementation, production changes, or governance actions beyond the authorized scope.

Route system-wide architecture, implementation, testing, CI/CD, and observability to their respective disciplines.

**An accepted decision is not evidence of successful implementation.**