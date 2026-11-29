### Changed

- Inbox updates, scheduled posts that are due, editor agent requests and queued background work start within moments of the change instead of waiting for the next once-a-second check, including across several server processes. Each process holds one extra PostgreSQL connection for notifications.
- An idle OpenPost server queries its database far less often: idle queue lanes, open inbox tabs and the inbox collector wait for PostgreSQL notifications and re-check only every 15 to 30 seconds.
