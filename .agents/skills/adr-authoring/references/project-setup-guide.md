# Decision Log Setup

Establish ADR conventions only when no applicable convention exists or the user requests a change.

Preserve existing repository policies and historical records.

## Default structure

docs/
  adr/
    README.md
    0001-first-decision.md
    0002-next-decision.md

For new logs, use sequential, zero-padded identifiers and lowercase imperative filenames.

Gaps are acceptable. Never reuse published identifiers.

## Setup protocol

1. Inspect repository documentation and existing architecture artifacts.
2. Identify existing decisions, review procedures, and decision authority.
3. Select a canonical ADR location.
4. Select a lightweight default template.
5. Define lifecycle, approval, and amendment rules.
6. Create an index using templates/adr-index.md.
7. Document the convention in appropriate repository instructions.
8. Create initial records only for decisions supported by available evidence.

## Template policy

Use Nygard for focused decisions.

Use MADR when decision drivers and option analysis require additional structure.

Introduce specialized formats only when justified.

## Repository instructions

Document:

- ADR location and index.
- When ADRs are required.
- Naming and identifier conventions.
- Approval authority and lifecycle transitions.
- Amendment and supersession policy.
- Expectations for confirmation and evidence.
- Responsibilities for index maintenance.

For agent instructions, provide a concise pointer to the ADR index and require inspection of relevant accepted decisions before consequential architectural changes.

Avoid duplicating the full ADR methodology across repository documents.

## Initial records

Distinguish:

- Established decisions supported by historical evidence.
- Proposed architectural decisions.
- Existing implementations with unknown rationale.
- Conflicting or unresolved historical decisions.

Do not manufacture accepted ADRs to document every existing technical choice.

Use retrospective records where justified.

## Delivery workflow

Follow the repository's existing review, issue, branch, and pull request conventions.

Do not create issues, commits, branches, or pull requests solely because a generic example recommends them.

## Maintenance

Keep the index synchronized with canonical records.

Preserve historical decisions.

Review relevant ADRs when architectural constraints or requirements materially change.

Avoid governance ceremonies that do not improve decision quality or traceability.