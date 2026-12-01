# ADR Lifecycle

Preserve decision history while making currently applicable architectural constraints discoverable.

Local lifecycle, approval, and amendment policies take precedence.

## States

| State | Meaning |
|---|---|
| Proposed | Recommendation awaiting a decision |
| Accepted | Authorized decision within explicit scope |
| Rejected | Proposal declined |
| Deprecated | Decision discouraged or being withdrawn without necessarily having a replacement |
| Superseded | Decision replaced by an identified successor |

Acceptance does not imply implementation or successful validation.

## Transitions

Proposed → Accepted

Proposed → Rejected

Accepted → Deprecated

Accepted → Superseded

Deprecated → Superseded

Other transitions require an applicable local policy.

## Acceptance

Record actual approval authority, approved scope, applicable date, and conditions.

When approval is unknown, retain proposed status or use the repository's equivalent unresolved state.

Do not infer acceptance from merged code, successful tests, implementation progress, or lack of objections.

## Amendment

Preserve original decision rationale.

Distinguish:

- Editorial corrections.
- Additional implementation evidence.
- Clarification without semantic change.
- Material changes to decision scope or constraints.

Apply repository amendment rules.

For immutable records, use linked follow-up records where required.

For living records, use dated and attributable amendments.

## Supersession

When replacing an accepted decision:

1. Create a successor with a stable identifier.
2. Explain why the previous decision no longer satisfies current requirements.
3. Identify affected scope and dependencies.
4. Obtain applicable approval.
5. Update predecessor status and successor links.
6. Synchronize the decision index.
7. Review associated confirmation mechanisms.

Do not mark an accepted decision superseded merely because its replacement has been proposed.

## Conflict management

When accepted ADRs conflict:

- Identify the specific conflicting requirements.
- Determine whether their scopes actually overlap.
- Preserve both records.
- Identify the relevant decision authority.
- Propose clarification or supersession.

Do not silently select one decision based on recency, numbering, or implementation convenience.

## Retrospective decisions

For decisions documented after implementation:

- Record the documentation date separately from the original decision date.
- Attribute historical facts to available evidence.
- Label inferred rationale as reconstructed.
- Mark unknown approval details explicitly.
- Do not invent historical deliberations.

## Review and maintenance

Review decisions when requirements, dependencies, risks, ownership, or operational conditions materially change.

Retain rejected, deprecated, and superseded records.

Never reuse published identifiers.

Maintain semantic links between related records and keep the index synchronized with actual lifecycle state.