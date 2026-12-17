# Decision Sustainability

Evaluate consequential decisions for long-term usefulness, feasibility, and reviewability.

Apply scrutiny proportionate to impact, uncertainty, and reversibility.

## Evaluation dimensions

### Strategic

Assess expected lifespan, future maintenance, dependencies, switching costs, and downstream consequences.

Identify decisions that optimize short-term outcomes at the expense of long-term requirements.

Short-term decisions are valid when their intended lifetime and limitations are explicit.

### Measurable

Identify observable success conditions and meaningful failure signals.

Use quantitative thresholds only when justified by requirements or evidence.

Document how outcomes will be reviewed.

### Achievable

Assess implementation capability, operational capacity, budget, migration effort, and ongoing ownership.

Compare against simpler viable alternatives.

Reject unnecessary complexity unsupported by current requirements.

### Requirement-driven

Trace the decision to actual business needs, technical constraints, security requirements, or quality attributes.

Distinguish binding requirements from preferences.

Identify changes in context that would invalidate the rationale.

### Durable

Separate durable architectural reasoning from specific tools and temporary implementation details.

Record relevant versions, assumptions, and external dependencies where they materially affect the decision.

Do not assume vendor independence is always achievable or desirable.

## Review protocol

Determine whether:

1. The underlying problem is clearly stated.
2. The decision addresses actual requirements.
3. Alternatives have been evaluated consistently.
4. Trade-offs and operational costs are visible.
5. The decision is feasible with available resources.
6. Acceptance and implementation evidence are distinct.
7. Important assumptions can be revisited.
8. Confirmation and review ownership are clear.

Classify findings where useful:

- BLOCKER: Invalid decision authority, violated essential requirement, or missing critical rationale.
- HIGH: Material risk or unsupported assumption.
- MEDIUM: Incomplete consequences, traceability, or review criteria.
- LOW: Editorial or optional improvement.

## Review outcome

Recommend one outcome:

- ACCEPT: Sufficiently supported for the proposed scope.
- REVISE: Material deficiencies require correction.
- VALIDATE: Additional evidence is needed.
- REJECT: The proposal conflicts with essential requirements or carries disproportionate risk.

A review recommendation is not formal acceptance.

## Source

Adapted from the sustainable architectural decision criteria referenced in the supplied source material:

https://www.infoq.com/articles/sustainable-architectural-design-decisions/