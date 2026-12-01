---
name: conventional-commit
description: Generate, validate, and execute Conventional Commits based on actual Git changes. Apply when creating commits, writing commit messages, reviewing staged changes, splitting unrelated changes, or maintaining consistent release history. Follow Conventional Commits 1.0.0 and repository-specific conventions while preserving existing work and staging boundaries.
---

# Conventional Commit

Create accurate, atomic, and semantically meaningful commits.

## 1. Context discovery

Before generating or executing a commit:

- Inspect `git status --short`, `git diff --staged`, and `git diff` as applicable.
- Inspect relevant untracked files when explicitly included in scope.
- Check repository instructions, commitlint configuration, release tooling, and recent commit history.
- Identify the actual change, its intent, affected components, and compatibility impact.

Base the commit message on changes included in the commit, not assumed intent or unrelated working-tree modifications.

Follow repository-specific conventions where compatible with Conventional Commits.

## 2. Commit boundaries

- Prefer atomic commits representing one coherent change.
- Separate unrelated features, fixes, refactoring, and maintenance when practical.
- Preserve existing staged and unstaged changes.
- Stage only files or hunks within the authorized scope.
- Never stage unrelated changes, secrets, credentials, or unintended generated artifacts.
- Do not use blanket staging commands unless their complete scope has been inspected and authorized.
- Stop and report conflicts, ambiguous staging boundaries, or suspected sensitive data.

## 3. Message format

Use Conventional Commits 1.0.0:

`type(scope)!: description`

The scope and breaking-change indicator are optional.

Select the type according to the actual semantic impact:

| Type | Purpose |
|---|---|
| feat | New functionality |
| fix | Correction of defective behavior |
| docs | Documentation-only changes |
| style | Formatting without behavioral changes |
| refactor | Restructuring without intended behavioral changes |
| perf | Performance improvements |
| test | Test additions or corrections |
| build | Build system or dependency changes |
| ci | CI/CD configuration and workflow changes |
| chore | Other maintenance activities |
| revert | Reversal of previous changes |

Use repository-defined types where applicable.

Do not misclassify changes to influence automated versioning.

## 4. Message rules

- Use a concise, imperative description.
- Describe the actual outcome rather than listing modified files.
- Prefer meaningful domain or component scopes.
- Follow repository language and length conventions; otherwise use English and target a subject of approximately 72 characters or fewer.
- Omit trailing punctuation from the subject.
- Add a body when intent, implementation consequences, or migration requirements need explanation.
- Separate subject, body, and footers with blank lines.
- Include issue references only when supported by context.

Mark backward-incompatible changes using `!` before the colon and/or a `BREAKING CHANGE:` footer.

Explain compatibility impact and required consumer actions when relevant.

## 5. Execution protocol

Distinguish between message generation and commit execution.

When asked to generate a message, return the proposed message without modifying repository state.

When authorized to commit:

1. Inspect and validate the intended changes.
2. Stage only authorized changes.
3. Reinspect the staged diff and confirm it contains only authorized changes. If unrelated changes were already staged, stop and report them instead of committing; leave them staged and untouched.
4. Construct and validate the complete commit message.
5. Execute `git commit` with safely passed message arguments.
6. Verify the resulting commit hash, message, and repository status.

Preserve repository hooks, signing requirements, and validation rules.

Never bypass failed hooks, amend existing commits, rewrite history, or push changes without applicable authorization.

If validation or commit execution fails, report the actual failure. Do not silently modify unrelated code to resolve it.

## 6. Output

For message generation, return only the complete Conventional Commit message unless explanation is requested.

For commit execution, report:

- Commit hash and subject.
- Relevant validation results.
- Remaining staged or unstaged changes, if any.

Never claim a commit was created without verifying successful execution.

Reference: https://www.conventionalcommits.org/en/v1.0.0/

**Commit messages must describe what changed, not what was intended to change.**