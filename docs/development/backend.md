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

## Outbound HTTP

Build every non-test outbound HTTP client through `internal/netguard` instead of `http.DefaultClient`, `http.DefaultTransport`, package-level `net/http` helpers, or bare `http.Client`/`http.Transport` literals. Both `forbidigo` in `apps/server/.golangci.yml` and `internal/netguard/outbound_enforcement_test.go` enforce this rule in CI.

- Use `netguard.NewHTTPClient` for URLs chosen outside OpenPost. It validates the `netguard.URLPolicy` at dial and redirect time, applies a default 30-second timeout, caps redirects at 5, strips `Referer` on every redirect, allows redirects only for `GET` and `HEAD`, and refuses cross-origin redirects when the request carries credentials, a signature, or a body. Callers that need stricter or wider limits pass explicit options (`WithNoRedirects`, `WithMaxRedirects`, `WithSameOriginRedirects`, `WithNoTimeout`).
- Use `netguard.NewFixedHostClient` for fixed service hosts chosen by OpenPost. It leaves `Transport` nil so `http.DefaultTransport` is looked up per request, applies an overall timeout, strips `Referer` on every redirect, allows redirects only for `GET` and `HEAD`, and refuses all cross-origin redirects by default (use `WithCrossOriginGETRedirects` only where plain uncredentialed GET discovery may redirect across hosts). Callers that wrap the default transport use `netguard.DefaultRoundTripper` or `netguard.CloneDefaultTransport`.
- Use `netguard.ReadBounded` and `netguard.DecodeJSON` (backed by `internal/bounded`) so remote responses fail closed above a stated byte limit.
- Pass errors from outbound requests through `netguard.SanitizeError` before storing, returning, or logging them so `*url.Error` addresses with embedded tokens or private webhook paths are stripped while non-`url.Error` errors stay intact and `errors.Is`/`errors.As` continue to match timeouts, cancellation, and typed refusals.
