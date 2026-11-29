### Changed

- OpenPost runs on PostgreSQL only. `OPENPOST_DATABASE_URL` (or `DATABASE_URL`) is required, and `OPENPOST_DATABASE_DRIVER` is removed. `OPENPOST_DATABASE_PATH` now only names a v7 SQLite file to import.
- Existing PostgreSQL databases upgrade in place from OpenPost v7.43.2. A database from an older v7 release stops with a message asking you to start v7.43.2 once first.
