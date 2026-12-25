### Changed

- Today, Analytics, search and the inbox load faster, most of all in workspaces with thousands of posts.
- Every page request does less work on the server and in the database, so a small self-hosted machine serves more people.
- Checking for new comments no longer rewrites the status of posts it cannot read, which removes most of the database writes an idle server made.
- Upgrading adds database indexes. This can take a few seconds on large databases, and saving waits until it finishes.
