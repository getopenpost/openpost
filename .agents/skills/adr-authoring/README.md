# ADR Authoring

Repository-aware architecture decision authoring, review, lifecycle governance, and evidence traceability for LLM-based engineering agents.

## Purpose

Preserve the reasoning behind consequential architectural decisions so future contributors can understand, verify, revisit, or supersede them responsibly.

## Capabilities

- Create and review Architecture Decision Records.
- Preserve repository-specific conventions.
- Identify conflicting and dependent decisions.
- Document alternatives, rationale, trade-offs, and consequences.
- Distinguish proposals, approvals, implementation, and evidence.
- Maintain decision history and lifecycle transitions.
- Connect architectural constraints to fitness functions.
- Bootstrap decision logs in new repositories.

## Package structure

| Path | Responsibility |
|---|---|
| SKILL.md | Primary agent instructions |
| agents/openai.yaml | Agent interface metadata |
| references/ | Conditionally loaded methodological guidance |
| templates/ | Reusable document structures |
| evals/ | Behavioral evaluation fixtures |

## Usage

Example requests:

- Document this architecture decision.
- Review ADR-012 for missing assumptions and consequences.
- Supersede ADR-007 without rewriting its historical rationale.
- Identify conflicts between accepted ADRs.
- Establish an ADR convention for this repository.
- Convert this architectural constraint into a fitness-function record.

## Design principles

Repository conventions take precedence over bundled defaults.

Architectural decisions remain distinct from implementation instructions and operational evidence.

References are loaded only when relevant. Evaluation fixtures are not part of normal execution.

## Requirements

No runtime dependencies.

Repository inspection requires access to the relevant project files. External references and evidence require appropriate access.

## Validation

The evaluation suite defines expected behavior and regression assertions.

The presence of evaluation fixtures does not establish that the skill has passed them.

## Provenance

This variant builds on the supplied adr-authoring material originally attributed to magnus919/hermes-profiles, commit 867a555.

See references/source-index.md for provenance, adaptation boundaries, and methodological references.

Retain applicable upstream licensing and attribution notices.