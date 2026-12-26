# Backend

The backend uses Echo for HTTP handling, Huma for OpenAPI generation, and Bun ORM for database access. PostgreSQL is the only supported database; set `OPENPOST_DATABASE_URL`.

This page is for contributors changing server code, storage behavior, or HTTP boundaries.

## Layering

- Handlers
- Services
- Database/models

## Expectations

- Platform logic must stay inside `internal/platform/`
- Prefer Bun ORM over raw SQL for normal queries
- Use dependency injection patterns from `main.go`

## Database reads

- Bun writes argument values into the SQL text, so every value makes a new statement. `database.Open` therefore runs Bun queries unprepared; preparing them cost a round trip and never paid back.
- A fixed statement that runs on nearly every request (session, membership, plan checks) goes through `database.QueryPrepared`, `ScanPrepared` or `SelectPrepared` with `$1` parameters. Use Bun for everything else.
- PgBouncer in transaction mode cannot keep prepared statements. `default_query_exec_mode=exec` or `statement_cache_capacity=0` in the database URL turns them off everywhere.
- Round trips cost more than most queries here. Load a list's related rows in one query per table, never one per row, and join facts that a request always needs together.
- Sweeps read each account once and write only what changed. A sweep that rewrites unchanged rows costs WAL and vacuum on every pass.
- Authorization is never cached. Make the check cheap instead.
