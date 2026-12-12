# Fitness Functions

Connect architectural decisions to repeatable, interpretable confirmation evidence.

A fitness function evaluates whether a defined architectural characteristic or constraint holds within an explicit boundary.

## Ownership

The ADR owns the decision, rationale, scope, and confirmation link.

The fitness-function record owns the measurement contract.

Test, CI/CD, telemetry, runtime, or governance systems own execution and raw evidence.

## Traceability

Maintain the chain:

ADR → Claim → Characteristic → Function → Evidence → Review

Each function must identify the decision claim it evaluates.

Do not equate proxy metrics with direct evidence.

## Function selection

Choose the narrowest meaningful scope:

| Scope | Application |
|---|---|
| Atomic | Single dependency, configuration property, or rule |
| Structural | Component relationships, layering, or topology |
| Scenario | Behavioral path across components |
| Holistic | System-wide architectural outcome |

State included boundaries, excluded paths, assumptions, and limitations.

Use multiple complementary functions when one check cannot support the complete claim.

## Evidence selection

| Evidence | Typical application |
|---|---|
| Static analysis | Dependency and structural constraints |
| Tests | Behavior under controlled scenarios |
| Runtime telemetry | Observed operational characteristics |
| Audit samples | Periodic or expensive verification |
| Structured expert review | Semantic or judgment-dependent decisions |

Prefer automated verification for deterministic constraints.

Use human review when mechanical confirmation is insufficient.

## Execution

Select cadence according to change exposure, failure speed, and verification cost:

- Change-triggered.
- Continuous.
- Scheduled.
- Event-triggered.

Record invocation, required inputs, environment, timeout, result destination, and failure behavior.

Missing or invalid evidence must not be interpreted as compliance.

## Threshold design

Define:

- Measured characteristic and unit.
- Population, denominator, and exclusions.
- Aggregation and observation window.
- Baseline and uncertainty.
- Pass, warning, and failure conditions.
- Harm boundary and threshold rationale.
- Minimum sample requirements where applicable.
- Authority required to change the threshold.

Use hard gates for reliable safety or compatibility invariants.

Use warnings and trend review for noisy or indirect measurements.

Avoid arbitrary thresholds and unsupported precision.

## Evidence validity

Evaluate false positives, false negatives, proxy limitations, and gaming opportunities.

Check whether the measured score can improve while the underlying architectural outcome worsens.

Consider:

- Sampling bias.
- Excluded failures or populations.
- Retry-until-success behavior.
- Stale or missing instrumentation.
- Unmeasured execution paths.
- Averages that conceal tail behavior.
- Manipulation of denominators.

Use representative samples, adversarial scenarios, auditable raw evidence, explicit exclusions, and complementary checks where justified.

A passing function is evidence only for its demonstrated scope.

## Result interpretation

Classify outcomes:

- PASS: Valid evidence satisfies the defined condition.
- FAIL: Valid evidence demonstrates a violation.
- INDETERMINATE: Evidence is insufficient, invalid, or unavailable.
- EXCEPTION: Authorized, bounded deviation with explicit risk acceptance.

An exception is not a pass.

Define blocking, warning, escalation, or review behavior according to risk.

## Ownership and exceptions

Identify:

- Decision owner.
- Function owner.
- Evidence consumer.
- Escalation authority.

One person may hold multiple roles.

Document exceptions with affected scope, rationale, risk, compensating controls, approver, start date, expiry, and exit criteria.

Do not silently suppress violations or weaken thresholds.

## Review and retirement

Review when:

- The ADR or measured boundary changes.
- Incidents expose coverage gaps.
- Evidence becomes stale or misleading.
- Threshold assumptions change.
- Ownership changes.
- Exceptions repeatedly expire or recur.

Retire checks when the underlying decision no longer applies or a verified replacement exists.

Record retirement rationale, authority, date, successor, last evidence, and unresolved risk.

Preserve historical evidence and update ADR links.

## Implementation boundary

Use templates/fitness-function-record.md to document the operational contract.

Delegate implementation to the relevant engineering discipline.

Do not claim enforcement exists until its implementation and evidence have been verified.