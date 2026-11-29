### Fixed

- External applications lose access to a workspace's posts as soon as their workspace grant is revoked. Publication commands previously still accepted their per-account grants. Account listings for a revoked grant now come back empty instead of failing with a server error.
