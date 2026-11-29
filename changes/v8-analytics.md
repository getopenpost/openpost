### Changed

- Analytics trend and follower days now follow the Workspace timezone from Workspace settings instead of UTC, including across daylight saving changes. An empty or unknown timezone uses UTC. Workspaces set to UTC see the same days as before.
- Custom analytics date ranges (`from` and `to`) are calendar days in the Workspace timezone, so the first and last day of a range are whole local days.
- The analytics export's daily table and its `from`/`to` dates use the same Workspace days as the dashboard. The export `timezone` still controls publish times and day, week and month grouping.
- The audit log merges its sources in one database query. A page can now hold fewer items than the limit when some events are hidden by projected filters, but paging continues to the end without skipping events.
