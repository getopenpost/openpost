# OpenPost v8: PostgreSQL only

OpenPost v8 runs on PostgreSQL only. The application drops SQLite, its dual-dialect code and its SQLite-only tests, and uses PostgreSQL features directly. Self-hosters keep a one-container install: the official image runs a bundled PostgreSQL when no external database is configured, and v7 SQLite data imports automatically on first start.

## Goals

- One SQL dialect in the application. No dialect branches, no SQLite rewrites, no SQLite test templates.
- PostgreSQL features where they remove code or fix behavior: `TIMESTAMPTZ`, `JSONB`, `citext`, `pg_trgm` and full-text search, `SELECT ... FOR UPDATE` and `SKIP LOCKED`, `LISTEN`/`NOTIFY`, window functions and time-zone-aware bucketing, `UNLOGGED` tables for disposable state.
- Zero-touch upgrade for v7 self-hosters, including users of the `latest` tag and copied compose files with only `/data` mounted.
- Light to run: stock PostgreSQL 17 with contrib extensions only. No extra services.

## Non-goals

- Row-level security. Authorization stays in the application only.
- `pgvector`, TimescaleDB, `pg_cron`, `pgcrypto` for secrets, partitioning.
- Replacing the job queue with River, DBOS or pgmq (see Jobs).

## Runtime

- Driver: pgx v5. Bun keeps the query layer through pgx's `database/sql` adapter; a pgx pool serves `LISTEN` and `COPY`.
- `OPENPOST_DATABASE_URL` selects an external PostgreSQL. When it is unset, the container image starts its bundled PostgreSQL 17 under the OpenPost process, with data in `/data/postgres`, listening only on a Unix socket. Release binaries outside the image require `OPENPOST_DATABASE_URL`.
- `OPENPOST_DATABASE_DRIVER` and `OPENPOST_DATABASE_PATH` are removed. `OPENPOST_DATABASE_PATH` is still read once, as the location of a v7 SQLite file to import.
- Required extensions: `citext`, `pg_trgm`, `unaccent`. All ship with PostgreSQL contrib and are trusted, so a database owner can create them.

## Schema and migrations

- One migration runner for PostgreSQL: ordered, embedded SQL files under a single advisory lock, each in its own transaction. It replaces the Go migration registry, the SQLite rebuild plans and the migration file locks.
- `0001` is the v7.43 PostgreSQL schema, taken from a fully migrated v7 database. Existing PostgreSQL databases from v7.0.0 (v7 migration 144) onward adopt it; `0003` replays the v7 migrations up to 184 that an older one is missing, with their data changes. v7.45.0 is the last v7 release; its final migration 185 changed data only, so a database at 185 adopts the same baseline and `0063` repeats that data change for databases v7 left at 184 or earlier. Databases from before v7.0.0 must start v7.45.0 once first; v8 explains this and exits.
- Later migrations convert to v8 types and add v8 indexes: `TIMESTAMP` to `TIMESTAMPTZ` (stored values are UTC), JSON text to `JSONB` (empty strings become `NULL` or the column's empty value), emails, usernames and handles to `citext`, trigram and full-text indexes, partial queue indexes, `UNLOGGED` rate-limit tables.
- The schema files are the source of truth. Bun models describe rows for queries; they no longer create tables.

## SQLite import (v7 to v8)

- A single isolated package reads a v7 SQLite database. It is the only code that imports a SQLite driver.
- On first start, when the PostgreSQL database is empty and a v7 SQLite file exists (`OPENPOST_DATABASE_PATH`, default `/data/db/openpost.db`), OpenPost copies a backup of the file, creates the `0001` schema, copies every table in foreign-key order in one transaction, converts values (integer booleans, text timestamps, JSON text), resets sequences, verifies row counts per table, then applies the remaining migrations. A failure rolls back and leaves the SQLite file untouched. On success the file is renamed to `openpost.db.migrated-to-postgres`.
- `openpost db import-sqlite --from <file> --to <url> [--dry-run]` runs the same import for external databases.
- Restoring a v7 instance backup ZIP uses the same importer.
- Supported source: v7 SQLite databases from v7.0.0 onward. Columns missing from older files take their defaults, and the data changes of the v7 migrations they are missing (`0003`) run in the import transaction. Files up to v7 migration 185 (v7.45.0) import; files from before v7.0.0 must start v7.45.0 once.

## Application changes

- Remove every dialect branch and SQLite-specific expression helper; write queries for PostgreSQL.
- Locking: replace no-op `UPDATE ... SET x = x` row locks with `SELECT ... FOR UPDATE` or `FOR NO KEY UPDATE`.
- JSON: query `JSONB` with operators and containment instead of `LIKE` on JSON text.
- Search: full-text (`tsvector`, `simple` configuration with `unaccent`) with ranking for posts, messages, comments and media text; `pg_trgm` for names, handles, emails and substring search. Remove leading-wildcard `LOWER(...) LIKE` scans.
- Live updates: `LISTEN`/`NOTIFY` replaces the inbox change polling loop; job inserts notify idle workers.
- Analytics: aggregate in SQL with window functions, `DISTINCT ON`, `generate_series` and `AT TIME ZONE` with the workspace's IANA zone.
- Instance backup: per-table `COPY` into the backup ZIP with a manifest, restored into an empty v8 schema. No `pg_dump` version coupling.

## Jobs

Keep the OpenPost queue. Its lease fencing is tied to provider-write records that prevent double posting; River, DBOS or pgmq would each require rebuilding and re-proving that guarantee, and DBOS's Go SDK is young. On PostgreSQL the queue claims with `FOR UPDATE SKIP LOCKED`, wakes on `NOTIFY` instead of waiting for the next poll, and uses partial indexes for due work. Retention prunes finished jobs.

## First-run setup (self-hosting)

From the Synology community guide and support load:

- Generate `OPENPOST_JWT_SECRET` and `OPENPOST_ENCRYPTION_KEY` on first start when unset and store them under `/data`; explicit values still win. Published example keys stop being a risk.
- After the first account on a self-hosted instance, close public registration unless `OPENPOST_DISABLE_REGISTRATIONS=false` is set explicitly. Invitations keep working.
- Derive `OPENPOST_PUBLIC_URL` and `OPENPOST_MEDIA_URL` from `OPENPOST_APP_URL` when unset.
- The image fixes `/data` ownership at start and drops root, so `user: 0:0` is unnecessary, and declares its own health check.

## Tests and CI

- Go tests run against PostgreSQL: one template database per test binary, one clone per test. `OPENPOST_TEST_POSTGRES_URL` is required; devenv runs PostgreSQL by default.
- Playwright suites start the server against a disposable PostgreSQL database.
- CI backend and browser jobs run a PostgreSQL 17 service.
- Delete SQLite-only tests and fixtures.

## Distribution and docs

- Image: add PostgreSQL 17 server binaries for the bundled mode.
- Compose templates (Umbrel, CasaOS, ZimaOS, Coolify, Dokploy, Portainer, Dockge, docker-compose.yml): bundled PostgreSQL by default, external PostgreSQL documented.
- Docs: install, upgrade from v7, backups, external PostgreSQL, settings reference, troubleshooting. Marketing and README stop promising a single binary with a single file database.

## Production

Hosted already runs PostgreSQL. Before release, rehearse the v8 migrations on a copy of the production database and time them. Release as v8.0.0 and deploy through the standard release.

## Phases

1. Foundation: PostgreSQL-only database package, migration runner, `0001` baseline and adoption, test harness on PostgreSQL, configuration.
2. Remove SQLite branches and SQLite-only tests across the server, package by package.
3. Features: v8 types, search, locking and notifications, analytics, backup, importer and bundled PostgreSQL, first-run setup.
4. Distribution: image, compose templates, devenv, CI, browser suites, docs, marketing.
5. Verification: all gates, full browser suites, production migration rehearsal, SQLite import rehearsal, release and deploy.
