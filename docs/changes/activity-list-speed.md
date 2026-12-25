### Changed

- The activity list opens faster on servers with many background jobs.
- The checks before deleting a workspace or organization no longer load every record it owns, so the dialog opens much faster.
- Analytics opens faster for workspaces with many posts. In API responses, the `label` of a post in the daily trends is now its first line, up to 160 characters, instead of its whole text.
- Upgrading records which workspace each background job belongs to. This takes a few seconds on large databases, and publishing waits until it finishes. Hosted and split `web`/`worker` setups must run v9.34.1 before this version.
