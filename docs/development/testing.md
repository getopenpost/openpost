# Testing

Run checks from the repository root. Start with the smallest scope that covers the change.

```bash
bun run check
bun run lint
bun run test
bun run build
```

`bun run verify` runs the format, check, lint, test, and build gates. Checks validate the current contracts, documentation links, release ownership, and generated artifacts. They also include the cached public production-build regression, so the complete check command costs more than typechecking alone. Repository script regressions run once in the test sweep. Explicit policy selectors retain their focused tests; CI runs the repository sweep in its own job beside the policy checks. `bun run check -- policy` omits Go reachability, which CI runs in the Go quality job; run `bun run check -- go-reachability` locally after Go changes. The full `check` keeps both.

Repository script tests use fixture time, not wall-clock waits. Keep a real delay only when the contract is time-bound, such as the UI build lock outliving proper-lockfile's 10-second stale window, and keep fixture Git repositories independent of the developer's commit signing.

The named commands run independent work in parallel. Turbo restores unchanged
type-check, generated-file, frontend lint, test, policy, and build tasks by content; Go reuses its
shared compile cache. Formatting and Go lint still scan their complete requested
scope. Use `TURBO_FORCE=true bun run check -- frontend` only when diagnosing
cache behavior, not as the normal feedback loop.

Ordinary pushes use the installed changed-file syntax and formatting hook. `bun run preflight` checks formatting, generated files, types, policies, lint, packages and mobile source. It also runs Go, repository and workspace tests. Workspace tests include Vitest's Chromium component suites. CI also runs Playwright suites, race checks and platform builds. See [Releases](./releases.md) for the complete local and CI boundaries.

For a small change, start with the owning test file and scoped check. A cache hit for an unchanged whole workspace does not predict the time after a source edit. Report changed-code timings separately from cached reruns, and measure deployment after local preparation.

While you work, run the fast loop after each edit:

```bash
bun run check:fast
```

It checks the format, lint, types and tests closest to the changed files, and prints one line for each check that passes. A failure prints its diagnostics and a `Repro:` command to run from the repository root. The end of the output lists what it left out.

- Import and Go package graphs select the tests. The tests of the marketing and UI sites join only when the site reaches a changed file; its types wait for the affected checks unless the site itself changed.
- A plain TypeScript edit checks the changed files and their TypeScript importers. A Svelte, message or shared package edit runs the web app's complete type check.
- Go edits vet the changed packages and the packages that import them, then test the changed packages. PostgreSQL starts only when those tests can reach it.
- When more than 12 Chromium test files are related, it runs the nearest and counts the rest.
- Configuration, workflows, dependency changes, paths without an owner and imports it cannot follow trigger full preflight. `--full` asks for it.

The fast loop does not replace the affected checks. Add `--base origin/main` once the work is committed; a clean checkout selects nothing and says so. `bash scripts/changed-files-check.sh --lint` only checks the format of changed files and lints those in the web app and sites.

`--agent`, or `OPENPOST_AGENT_OUTPUT=1`, gives any root check, lint or test command the same short output.

Before pushing, run the affected local checks:

```bash
bun run check:affected
bun run check:affected --base origin/main --plan
bun run check:affected --base origin/main
```

Without `--base`, the command includes unstaged, staged and non-ignored untracked paths. With `--base REV`, it also includes committed changes since the merge-base of that local revision and `HEAD`. It never fetches the base. Ambiguous names fail even when Git warnings are disabled; use an explicit name such as `refs/heads/main` to select a particular ref. Use `--base` after committing so the branch changes remain selected. A clean no-base run selects no work and does not validate `HEAD`. Conflicts, invalid revisions and invalid or duplicate flags fail before checks start.

The command checks the selected files for syntax, formatting, whitespace and lint, then runs the checks and tests selected by [the affected-checks script](../../scripts/affected-checks.mjs). Deletions select the former owner. Renames select both owners.

- Shared packages select their consumers or dedicated package checks. Changes under `apps/web/src/lib/` and `apps/web/messages/` select the web app, marketing and UI site.
- Assets and deployment files select the assets and workflow checks respectively. Mobile changes run `check:source`. Run Playwright separately for browser specs.
- Repository-wide inputs such as the root lockfile or CI workflow, unclassified paths and unresolved package consumers trigger full preflight.

Use `--plan` to see changed paths, base revisions, commands, working directories, explicit environment overrides, fallback reasons and omitted checks. It runs no checks and omits inherited environment values. The listed arguments precede Turbo cache routing.

Local checks leave Playwright E2E, security scans, race and Hosted integration checks, production builds, container smoke tests and platform packaging to separate gates. [Release preflight](./releases.md) also checks release inputs and runs the selected application browser tests. CI qualifies the release.

Targeted commands are available for faster iteration:

```bash
bun run test -- backend
bun run test -- frontend
bun run test -- cli
bun run test -- e2e
bun run test -- e2e-app
```

Run `bun run test -- backend` or `bun run test -- e2e-app` from the root.
Both start a checkout-local PostgreSQL 17 test server as needed. They reuse
a reachable `OPENPOST_TEST_POSTGRES_URL` when supplied. CI requires that URL.
Use a dedicated test instance whose role can create databases and has
superuser privileges for `testdb.NewNoFK`. Go clones a template per test.

`e2e-app` builds the frontend first. Stop `bun dev` in the same checkout before
you run it or `bun run build -- frontend`, or use another worktree. Development
and production builds write different translation layouts to
`apps/web/src/lib/paraglide`. Running both can break the build and stall Vite.

Pass a Go package or Playwright file after the scope to run a smaller selection with the same database setup.

```bash
bun run test -- backend ./internal/queue -run TestWorker
bun run test -- e2e-app inbox.spec.ts --workers=1
bun run test -- e2e guides.spec.ts
```

For a direct Go or Playwright run, export the URL before changing directories.

```bash
export OPENPOST_TEST_POSTGRES_URL="$(bun scripts/test-postgres.mjs url)"
```

App and capture suites use `psql` to recreate `openpost_e2e_<OPENPOST_APP_E2E_PORT>`
on the test server. Give concurrent runs different ports. Seed browser fixtures
through `execute()` in `tests/app/database.ts`. Stop the checkout test server
with `bun scripts/test-postgres.mjs stop` when you no longer need it.

Use the pinned Playwright Chromium installed by `bun run setup`, and run one browser suite at a time. For visible changes, verify representative desktop and phone widths, keyboard and touch access, overflow, action visibility, and browser console health.

The app's `test:browser` command prepares translations and runs component, route and dialog tests in batches. Local runs default to two concurrent batches. CI supplies a shard argument and runs one batch at a time per shard. Production-mode preview tests run separately. Keep the real translation catalogue and file isolation when tuning this loop.

One-shot component runs omit source maps only for generated Paraglide JavaScript. The loader preserves the JavaScript bytes and authored source maps; watch and coverage runs bypass it. A custom CLI reporter can replace the root eligibility reporter and leave this optimization off.

On the development laptop on 2026-10-26, the maintained four-shard command passed 315 files and 1,387 cases in 7m19s, including preparation. The separate production command passed two files and three cases in 21.5s. An earlier admitted run of the same case inventory took 11m05s for development, but it was not a paired benchmark and test-body timings varied. These numbers describe component tests, not full preflight or deployment.

The complete local preflight passed in 16m16s on 2026-10-27 in a prepared checkout with partial cache reuse. Generation, type and policy checks took 4m12s, repository regressions 1m06s, and workspace tests 10m28s. Go results and 16 of 24 workspace tasks were cached. This is neither a cold-run estimate nor a five-minute release-preparation guarantee.

Browser suites start their own preview servers by default so an old process on the configured port cannot satisfy the test preflight. Set `OPENPOST_APP_E2E_REUSE_SERVER=1`, `OPENPOST_MARKETING_E2E_REUSE_SERVER=1`, or `OPENPOST_DOCS_E2E_REUSE_SERVER=1` only when deliberately testing an already-running matching server.

## Authoring guardrails

Keep tests coupled to real production behavior and deterministic signals:

- **No test-only production seams:** Do not add exported wrappers, setters, or `__*ForTesting` hooks to production code solely for tests. Exercise live production entry points or keep helper wiring inside test files.
- **Copying posts for real:** `tests/app/copies.spec.ts` connects accounts of the Mastodon stand-in in `scripts/e2e-external-boundaries.ts` and lets the real jobs read and publish there. The stand-in follows Mastodon's API documentation, not OpenPost's reader. Time passes by moving stored times with SQL, never by waiting.
- **No `page.unroute()` or `{ times: 1 }` mid-test in Playwright:** Keep mocked routes registered for the lifetime of the test and switch responses with a test-local flag so Chromium never strands in-flight requests.
- **No wall-clock upper bounds outside benchmarks, and no fixed sleeps to prove absence:** Synchronize on real state changes (such as `testdb.AfterQuery`, `testing/synctest.Test`, worker settlement, or DOM and network state) instead of `time.Sleep`, `setTimeout`, or timing assertions.
- **Restore globals, timers, and spies in `finally` or `afterEach`:** Vitest's `server` project runs with `isolate: false`, so every `vi.stubGlobal`, fake timer, or spy must tear down immediately on exit rather than relying on `unstubGlobals` running before the next file's module imports.
