### Changed

- OpenPost runs on PostgreSQL only. `OPENPOST_DATABASE_URL` (or `DATABASE_URL`) is required, and `OPENPOST_DATABASE_DRIVER` is removed. `OPENPOST_DATABASE_PATH` now only names a v7 SQLite file to import.
- Existing PostgreSQL databases upgrade in place from any v7 release from v7.0.0 on.
