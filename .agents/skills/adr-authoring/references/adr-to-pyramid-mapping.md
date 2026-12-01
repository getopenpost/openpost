# ADR-to-Pyramid Mapping

Apply only when the repository already uses layered artifact navigation or the user explicitly requests it.

Do not introduce a pyramid structure as a default ADR organization model.

## Mapping

| Layer | Content |
|---|---|
| L1: Navigation | Decision index, identifiers, status, scope, canonical links |
| L2: Analysis | Current decision rationale and relevant architectural views |
| L3: History | Superseded decisions and historical context |

## Rules

- Preserve canonical ADR paths and identifiers.
- Use index links rather than duplicating decision content.
- Preserve repository lifecycle and amendment policies.
- Do not move records solely because their status changes.
- Ensure historical decisions remain discoverable.
- Distinguish navigation summaries from authoritative records.

## Architectural views

Where C4 or comparable architecture models exist, link relevant ADRs to affected systems, containers, components, or relationships.

Create reciprocal links when practical.

Do not require every ADR to reference a diagram when the decision does not materially affect one.

## Ownership

The ADR remains authoritative for decision rationale and scope.

Architecture models describe structural or behavioral consequences.

Indexes support navigation and discovery.

Implementation repositories and operational systems own execution evidence.

Do not maintain multiple authoritative copies of the same decision.