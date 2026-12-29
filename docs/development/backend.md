# Backend

The Go server in `apps/server` uses Echo for HTTP, Huma for OpenAPI and Bun ORM for persistence. PostgreSQL is the only supported database. Wire dependencies in `cmd/openpost/main.go`. Handlers validate requests, services enforce product rules and `internal/platform/` owns provider API calls.

## Schema and upgrades

Set `OPENPOST_DATABASE_URL` for a standalone binary. The official image starts PostgreSQL 17 under `/data/postgres` when the URL is unset. Run `migrate` once before starting separate Hosted `web` and `worker` processes. Self-hosted `all` migrates on startup.

Add an ordered SQL file to [the schema directory](../../apps/server/internal/database/schema/) for each change. Each file runs once in its own transaction. Keep shipped files immutable and allow the previous release to run on the new schema during rollout and rollback.

- Fresh installations start with [the v7.43.2 baseline](../../apps/server/internal/database/schema/0001_v7_baseline.sql). Older v7 migration numbers in feature guides refer to that history.
- [The v7 catch-up migration](../../apps/server/internal/database/schema/0003_v7_catch_up.sql) applies missing v7 changes to existing PostgreSQL databases. The SQLite importer copies v7 data into the baseline and applies missing data changes. See [Upgrade to v8](https://openpo.st/docs/self-hosting/upgrade-to-v8) for supported versions and backups.

## Database reads

- Prefer Bun ORM for ordinary queries. Bun writes values into the SQL text, so `database.Open` runs those queries unprepared to avoid preparing a different statement for each set of values.
- A fixed statement that runs on nearly every request (session, membership, plan checks) goes through `database.QueryPrepared`, `ScanPrepared` or `SelectPrepared` with `$1` parameters. Use Bun for everything else.
- If a connection pool cannot preserve prepared statements, set `default_query_exec_mode=exec` or `statement_cache_capacity=0` in the database URL to disable them.
- Round trips cost more than most queries here. Load a list's related rows in one query per table, never one per row, and join facts that a request always needs together.
- Sweeps read each account once and write only what changed. A sweep that rewrites unchanged rows costs WAL and vacuum on every pass.
- Authorization is never cached. Make the check cheap instead.
