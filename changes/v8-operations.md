### Added

- The container image runs a bundled PostgreSQL 17 in `/data/postgres` when `OPENPOST_DATABASE_URL` is unset. It listens only on a Unix socket, and OpenPost starts and stops it.
- On first start against an empty PostgreSQL database, OpenPost imports the v7 SQLite file at `OPENPOST_DATABASE_PATH` (default `/data/db/openpost.db`), keeps a `openpost.db.pre-v8-backup` copy, and renames the file to `openpost.db.migrated-to-postgres`. A failed import rolls back and leaves the file untouched. SQLite files from v7.0.0 onward are supported.
- `openpost db import-sqlite --from <file> --to <url> [--dry-run]` runs the same import by hand and prints the row count of every table.

### Changed

- Instance backups export every table with PostgreSQL `COPY` and restore into a fresh v8 schema in one transaction. A v7 backup ZIP restores through the SQLite importer. Backup operations now exclude each other across processes.
- The image starts as root only to fix the ownership of `/data`, then runs as the `openpost` user, so `user: 0:0` is no longer needed. Started as another user, for example `user: 1000:1000`, it runs directly. The image no longer ships SQLite or sets `OPENPOST_DATABASE_DRIVER` and `OPENPOST_DATABASE_PATH`.
- Release binaries need `OPENPOST_DATABASE_URL` unless PostgreSQL server programs are on `PATH`.
