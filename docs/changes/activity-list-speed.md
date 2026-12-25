### Changed

- The activity list opens faster on servers with many background jobs.
- The checks before deleting a workspace or organization no longer load every record it owns, so the dialog opens much faster.
- Analytics opens faster and downloads far less for workspaces with many posts. The posts behind each day load just after the chart.
- In the API, the daily trends of `GET /analytics` now add up each account instead of listing every post for every day, and `posts` lists the posts published in the range. The new `GET /analytics/top-posts` names the posts that gained most on each day, or in each run of days.
- Upgrading records which workspace each background job belongs to. This takes a few seconds on large databases, and publishing waits until it finishes. Hosted and split `web`/`worker` setups must run v9.34.1 before this version.
