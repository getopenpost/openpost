### Changed

- Finished background jobs are now pruned hourly: completed jobs after 30 days and failed jobs after 90 days, measured from their last run. Pending and running jobs are never pruned, and posts, destinations, lifecycle events and delivery receipts keep their own history. Operators who need longer job history should export it before upgrading.
- Background jobs now record when they were created, and `GET /api/v1/jobs` returns it in `created_at`. Cursor pages of the job feed skip the total count and report `X-Total-Count: 0`; the first page still reports the total.

### Fixed

- Scheduled posts publish on time while other background work runs: publishing has its own worker lane instead of waiting behind AI builds, image generation, media probes and sweeps.
- Every background job now runs with a deadline. A job that hangs past it stops renewing its lease, so crash recovery retries it and its lane moves on to the next job.
- A job that loses its lease to another worker stops at once instead of running twice.
- Retrying one destination of a post no longer changes the retry time shown for the post's other destinations, and an interrupted attempt can no longer overwrite the retry time of a newer one.
