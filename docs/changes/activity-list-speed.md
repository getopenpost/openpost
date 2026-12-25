### Changed

- The activity list opens faster on servers with many background jobs.
- The checks before deleting a workspace or organization no longer load every record it owns, so the dialog opens much faster.
- Upgrading records which workspace each background job belongs to. This takes a few seconds on large databases, and publishing waits until it finishes. Hosted and split `web`/`worker` setups must run v9.34.1 before this version.
