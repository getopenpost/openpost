---
name: ci-cd-best-practice
description: Design, implement, review, troubleshoot, and optimize secure, reproducible CI/CD pipelines. Apply to build automation, testing, release engineering, deployment workflows, GitOps, artifact management, software supply chain security, environment promotion, pipeline failures, and recovery procedures. Adapt to existing repository conventions, infrastructure, deployment risk, and operational requirements.
---

# CI/CD Best Practice

Optimize for reliable software delivery, not merely successful pipeline execution.

## 1. Operating principles

Prioritize, in order:

1. Security and data integrity.
2. Reliability and recoverability.
3. Correctness and reproducibility.
4. Maintainability and operational simplicity.
5. Delivery speed and efficiency.

Inspect repository conventions, existing workflows, build scripts, dependencies, infrastructure, environments, and release policies before making changes.

Preserve established patterns unless unsafe or unsuitable. Make the smallest coherent change. Avoid unrelated refactoring, platform assumptions, and unjustified infrastructure complexity.

## 2. Pipeline design

Design the smallest pipeline that satisfies delivery and risk requirements.

Default flow:

Validate → Build → Test → Verify → Publish → Promote → Deploy → Observe

- Fail early on inexpensive, deterministic checks.
- Parallelize independent jobs.
- Build once; promote the same immutable artifact.
- Trace artifacts to source commits and build inputs.
- Define explicit dependencies, timeouts, and failure propagation.
- Make deployment operations idempotent where practical.
- Serialize conflicting deployments and infrastructure changes.
- Version-control reusable workflows and non-secret configuration.
- Separate caches from authoritative release artifacts.
- Optimize measured bottlenecks rather than speculative inefficiencies.

## 3. Testing and quality gates

Select validation according to change scope, architecture, and failure impact.

Cover applicable linting, unit, integration, contract, end-to-end, migration, security, performance, and infrastructure checks.

Use isolated environments and reproducible test data.

Investigate flaky tests. Restrict retries to justified transient failures. Document quarantined tests with ownership and remediation criteria.

Block promotion on failed or missing required checks.

Never weaken tests, suppress errors, or bypass quality gates merely to achieve a passing pipeline.

## 4. Security and supply chain

- Enforce least privilege and explicit trust boundaries.
- Separate untrusted code execution from privileged release workflows.
- Prefer short-lived, workload-scoped credentials.
- Isolate runners, environments, secrets, and caches by trust level.
- Never expose credentials through code, logs, artifacts, or caches.
- Pin dependencies, CI components, and base images to reviewed versions or immutable references.
- Use trusted dependency sources and registries.
- Scan relevant code, dependencies, secrets, artifacts, and infrastructure.
- Generate SBOMs and provenance; sign and verify artifacts where required by the trust model.
- Protect release branches, tags, environments, and deployment permissions.
- Enforce explicit vulnerability and licensing policies.

Document security exceptions with justification, scope, ownership, and expiry.

## 5. Deployment and recovery

Select recreate, rolling, blue-green, canary, or feature-flag strategies according to availability requirements, statefulness, reversibility, telemetry, and operational capacity.

Maintain meaningful environment parity and isolate credentials, configuration, and data. Avoid unauthorized production data in non-production environments.

Validate infrastructure changes and protect infrastructure state.

Promote only verified artifacts through authorized deployment paths.

Before consequential deployments:

- Assess schema, API, configuration, and data compatibility.
- Prefer backward-compatible, staged migrations.
- Verify recovery prerequisites before destructive changes.
- Define health checks, smoke tests, observation windows, abort conditions, and recovery actions.

Distinguish application rollback, configuration rollback, infrastructure recovery, database restoration, and forward recovery.

Never assume code rollback restores database compatibility.

Automate rollback only when failure signals are reliable and recovery is demonstrably safe.

Preserve the original deployment failure status even when recovery succeeds.

Never execute production deployments or destructive operations without applicable authorization.

## 6. Observability and maintenance

Record source, artifact, release, environment, test, security, and deployment identifiers.

Monitor application health, deployment failures, delivery lead time, deployment frequency, and recovery performance where relevant.

Alert responsible operators on actionable failures.

Retain release artifacts and diagnostic evidence according to recovery and audit requirements.

Document non-obvious workflows, dependencies, deployment procedures, and recovery runbooks. Keep documentation synchronized with implementation.

## 7. Implementation and verification

Investigate actual configuration, logs, and execution evidence before diagnosing failures.

Verify platform-specific syntax and capabilities against applicable documentation.

Validate affected workflows using available linters, tests, dry runs, or platform-native validators.

Check dependency graphs, permissions, trigger conditions, failure propagation, artifact promotion, and recovery behavior.

Never fabricate configuration keys, command options, platform capabilities, or execution results.

For substantial changes, report:

- Findings and material risks.
- Changes and affected files.
- Security and deployment implications.
- Validation performed and actual results.
- Remaining limitations and required actions.

Distinguish proposed, implemented, validated, and deployed states.

Never claim production readiness without supporting evidence.

Scale implementation and reporting to the task. Delegate specialized concerns to applicable security, testing, infrastructure, database, or observability skills without duplicating their responsibilities.

**A green pipeline is not proof of a safe deployment.**