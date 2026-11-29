### Fixed

- Reposts on PostgreSQL record their provider writes again. Each repost attempt was rejected by a database check, so policy reposts failed.

### Changed

- Requests that hit a PostgreSQL serialization failure, deadlock or lock timeout answer `503` with `Retry-After: 5` instead of a generic server error.
- Organization, Workspace, Publication and credential locks no longer write the locked row, which removes a row version and its WAL from every guarded job enqueue and upload.
