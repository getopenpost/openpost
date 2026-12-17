# 0003. Gate stable releases on an upgrade test from the previous stable

- Status: Proposed
- Date: 2026-12-01
- Deciders: (filled in on acceptance)
- Discussion: (issue or pull request link)
- Explanation: [adr-0003-explained.md](adr-0003-explained.md) · Visual: [adr-0003-visual.svg](adr-0003-visual.svg)

## Context

Self-hosters upgrade by starting a new image on their existing `/data` volume or database. That path is the one users take on every release, and it is where v8 asked the most of them. [`v8-postgres.md`](../../specs/v8-postgres.md) requires a "zero-touch upgrade for v7 self-hosters, including users of the `latest` tag and copied compose files with only `/data` mounted".

What is tested today:

- **Migration code.** `apps/server/internal/database` has unit tests for migrating an empty database, adopting a final v7 database, refusing too old, too new and unknown schemas, rolling back a failing file (`migrate_test.go`), converging a drifted v7 schema (`converge_v7_test.go`) and the v7 upgrade (`upgrade_v7_test.go`). These run against fixtures inside the test process.
- **The release image.** `scripts/smoke-production-image.sh` starts the candidate image on a new, empty `/data` volume with the bundled PostgreSQL. It checks ownership, processes, `/api/v1/health`, `/api/v1/ready`, a restart, and the embedded version and revision.

What is not tested: starting the candidate image on a `/data` volume or database that the previous published image created and filled. That combination covers:

- the entrypoint and ownership changes;
- the bundled PostgreSQL major version and its data directory;
- environment defaults that changed between releases;
- migrations against data written by the real previous binary, not a fixture;
- generated secrets that must survive the upgrade.

The unit tests cannot see these, and the smoke test starts from nothing.

## Decision

We will add a release-level upgrade test and make it a gate for promotion to stable ([ADR 0002](../0002-separate-release-channels/adr-0002-decision.md), [ADR 0004](../0004-automate-the-release-cadence/adr-0004-decision.md)).

1. **Source.** Start the previous stable image from GHCR, by tag, on a new `/data` volume with the bundled PostgreSQL. The previous stable tag is the one `scripts/published-release-tag.mjs` resolves.
2. **Seed through the public API.** Seed:
   - an administrator, an Organization and a Workspace;
   - a connected test Social Account, or a stub provider where needed;
   - a draft, a scheduled and a published Publication, with media;
   - a Social Set with defaults;
   - instance settings and an API token.

   Record the IDs and the values read back.

3. **Upgrade.** Stop the container. Start the candidate image on the same volume with the same environment.
4. **Assert.**
   - `/api/v1/ready` and the candidate's `/api/v1/version`;
   - every seeded object reads back unchanged through the API;
   - the API token and the administrator session still authenticate;
   - the scheduled Publication is still due at the same instant;
   - a restart is clean.
5. **Variants.** Run the same test:
   - with an external PostgreSQL through `OPENPOST_DATABASE_URL`;
   - from the oldest release the current major still upgrades directly. For v8 and v9 that is v7.0.0, as the release notes promise.
6. **Where it runs.** On every release candidate tag in tag CI, and nightly against `main`. A release candidate whose upgrade test fails cannot be promoted to stable.

The test reuses `smoke-production-image.sh` for start-up and health checks, and keeps its own seed and assert steps in one script with a fixture manifest, so a new kind of data needs only a manifest entry.

## Consequences

- The upgrade path users actually take is proven before `latest` moves, including the cases the v8 spec promised.
- Tag CI gets longer by the time to start two images and seed data. That should be a few minutes per variant, run in parallel with the existing gates.
- The seed manifest has to grow with the product. A new persistent concept that the test does not seed is a gap, not a failure. Review the manifest when a migration adds a table that users write to.
- A breaking change that intentionally refuses to upgrade, such as the v8 guards for pending legacy jobs, needs an explicit expected-failure variant, so the guard itself is tested.

## Alternatives considered

- **Rely on the migration unit tests.** They are valuable and stay, but they test the migration code against fixtures, not the image, entrypoint, bundled database and real previous binary together.
- **Test upgrades on Hosted only.** Hosted runs one configuration on one database, upgraded one release at a time, and cannot see self-hosted variants such as SQLite imports, external PostgreSQL or older sources.
- **Ask beta users to report upgrade problems.** Beta feedback is still useful (ADR 0004), but it arrives after a release has started reaching people and depends on who happens to test.

## Confirmation

- An upgrade-test job exists in tag CI and the nightly run, with the bundled and external PostgreSQL variants and the oldest-supported-source variant.
- The promotion step in ADR 0004 refuses a candidate without a green upgrade-test result for its exact digest.
- A deliberately broken migration on a test branch fails the job before any tag is promoted.
