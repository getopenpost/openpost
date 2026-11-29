# Database

OpenPost v8 runs on PostgreSQL 17 only. The official container image includes a PostgreSQL server and uses it when `OPENPOST_DATABASE_URL` is unset. Point `OPENPOST_DATABASE_URL` at your own PostgreSQL to use an external server.

## Bundled PostgreSQL

With no `OPENPOST_DATABASE_URL`, the image starts PostgreSQL 17 under the OpenPost process. Its data lives in `/data/postgres`, and it listens only on a Unix socket, never on the network. Mount `/data` on durable storage.

Do not copy `/data/postgres` while the container runs. Stop the container first, or use the instance backup in **Settings → Advanced → Instance**.

## External PostgreSQL

```sh
OPENPOST_DATABASE_URL=postgres://openpost:secret@db.internal:5432/openpost?sslmode=require
```

- Use PostgreSQL 17.
- The database needs the `citext`, `pg_trgm` and `unaccent` extensions. They ship with PostgreSQL contrib and are trusted, so the database owner can create them.
- Percent-encode special characters in the password. Set `sslmode` to match the server.
- Release binaries outside the image always need `OPENPOST_DATABASE_URL`.

Connection pools use explicit per-process limits. The combined single-process role allows 20 open connections, web allows 16, worker allows 8, and migration allows 2. Count these limits across every replica when sizing the PostgreSQL service. OpenPost logs the effective budget at startup. Every process also reports new connection waits or a transition into pool saturation through standard output.

## Importing v7 SQLite data

`OPENPOST_DATABASE_DRIVER` no longer exists. `OPENPOST_DATABASE_PATH` is read only as the location of a v7 SQLite file to import, and defaults to `/data/db/openpost.db`. On first start with an empty PostgreSQL database, OpenPost imports the file, verifies row counts and renames it to `openpost.db.migrated-to-postgres`. See [Upgrade to v8](https://openpo.st/docs/self-hosting/upgrade-to-v8).

```sh
openpost db import-sqlite --from <file> --to <url> [--dry-run]
```

## Cloud mode

When `OPENPOST_EDITION=cloud`, OpenPost refuses to start unless `OPENPOST_DATABASE_URL` is set.
