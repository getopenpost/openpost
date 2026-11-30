### Changed

- OpenPost v8 upgrades databases from any v7 release from v7.0.0 on, SQLite and PostgreSQL alike, so installs pinned to an older v7 tag (such as the Umbrel app on v7.39.0) no longer need to start the last v7 release first. On the first start v8 applies the v7 changes the database had not reached, then its own. A database from before v7.0.0 still stops with a message asking you to start v7.45.0 once.
