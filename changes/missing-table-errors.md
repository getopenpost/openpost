### Fixed

- Publishing no longer falls back to sending a thread's flattened first post when its segments cannot be loaded. The job fails with the database error instead, and media, history and delivery reads report real database errors rather than empty results.
