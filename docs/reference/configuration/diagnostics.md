# Maintainer diagnostics

Self-hosted instances send privacy-limited diagnostic reports to OpenPost so crashes and failed operations can be fixed for every deployment, not just Hosted. This channel is separate from product analytics: an operator's own PostHog project stays theirs, and diagnostic reports never carry user identities, sessions, or product events.

## Defaults and opt-out

Reporting is **on by default**. Instances report to the official receiver at `https://app.openpo.st/api/v1/diagnostics/ingest` unless the operator overrides it. To opt out completely:

```dotenv
# Prevent diagnostic reports from being sent to OpenPost.
OPENPOST_DIAGNOSTICS_ENABLED=false
```

Application browser test servers explicitly disable diagnostics and product telemetry. Maintainer diagnostics tests deliver to local HTTP receivers.

The environment disable always wins, stops sending, and clears pending reports. Upgrading OpenPost activates this channel where previous versions sent nothing; the change is called out in the release notes. Browser reports additionally stop when Do Not Track or Global Privacy Control is set, regardless of the instance switch.

## What is reported

Reports answer "what broke, in which build, under what technical conditions":

- release and revision, browser/backend/worker surface, operation (route template, job type, or normalized location)
- normalized error code (`api_5xx`, `http_panic`, `worker_failed`, `publish_failed`, `media_failed`, `export_failed`, `startup_failed`, `browser_uncaught`, `browser_unhandled_rejection`, provider outage codes)
- provider (allowlisted platforms only), HTTP method and status, retry/attempt counts, database/storage drivers, sanitized stack frames, occurrence counts
- known error types, such as a deadline, DNS failure, refused connection, missing file, browser TypeError, or exhausted browser storage. Unknown errors omit this field.

Reports never contain user or workspace identities, post text, prompts, media URLs, credentials, raw provider responses, instance domains, request/response bodies, cookies, headers, or client IPs. Payloads are built from an allowlist; unknown fields are rejected. Browser reports include known error types and up to 24 compiled app script locations, without function names or message text. When no script location exists, they use a route template, without project IDs or usernames.

Known error types are recovered from typed errors, without reading their messages. A handler that writes a 5xx response without returning an error supplies only its HTTP method and status. The absence of an error type does not mean the request had no underlying error.

## Investigate a report

Compare the report's build with the current release and inspect changes since that version. Match its operation and UTC observation time against the reporting operator's local logs. Ask for the full local stack or error privately when the report lacks a known error type or points only to a route. An installation ID cannot identify its operator or grant access to their logs.

Counts show reporting installations with failures, not people or total self-hosted use. Quiet installations, opted-out installations, and failed deliveries are absent; one operator may run several installations.

These are privacy-limited reports, not anonymous telemetry: each installation generates a random installation ID, and the receiving infrastructure observes the connecting server's IP.

## Coverage

- Uncaught browser exceptions and unhandled promise rejections (chunk-load deployment skew is excluded; it has its own recovery).
- Unexpected API failures and panics, including Huma-generated 5xx responses the error hook never sees.
- Worker panics, failed publishing, media processing, and editor export failures, reported even when the terminal job state could not persist.
- First occurrence plus samples with counts for repeated background failures.
- Startup failures (database init, migrations) through an early boundary that works without the application database.
- Expected failures (expired credentials, rate limits, provider outages) as structured codes with counts.
- Validation errors, 404s, cancellations, arbitrary console output, and application logs are not reported.

Delivery never blocks application work: bounded in-memory queue, short timeouts, backoff, drop-when-full, and hourly caps. `SIGKILL` and abrupt shutdowns cannot be caught, so delivery is best-effort.

## Configuration

```dotenv
# Send diagnostic reports to OpenPost. On by default.
OPENPOST_DIAGNOSTICS_ENABLED=true
# Receiver endpoint. Defaults to the official OpenPost receiver.
OPENPOST_DIAGNOSTICS_RECEIVER_URL=https://app.openpo.st/api/v1/diagnostics/ingest
# Installation identity file. The release container defaults this to the
# persistent /data volume; standalone installs may override the path.
OPENPOST_DIAGNOSTICS_STATE_FILE=/data/diagnostics-installation-id
# Public cross-instance ingest endpoint. Off unless this instance IS the
# official receiver. Hosted enables it with the maintainer webhook below.
OPENPOST_DIAGNOSTICS_INGEST_ENABLED=false
# Server-only maintainer Discord webhook. Use the _FILE companion for a
# managed secret. Never commit this value.
OPENPOST_DIAGNOSTICS_DISCORD_WEBHOOK_URL=
```

Use the `_FILE` companions (`OPENPOST_DIAGNOSTICS_DISCORD_WEBHOOK_URL_FILE`) for managed secrets. Webhook URLs never appear in logs, API responses, or the repository.

## The official receiver

`POST /api/v1/diagnostics/ingest` accepts reports from any OpenPost instance when `OPENPOST_DIAGNOSTICS_INGEST_ENABLED=true`. It is unauthenticated by design (reporting instances hold no account here); protection comes from strict schema validation, a 16 KB body cap, per-installation hourly quotas, a global per-minute cap, and bounded Discord delivery. The first actionable report opens a Discord message. Matching reports from the same installation update its count and observation times in place at most once every ten minutes. A different build, operation, error, provider, driver or top stack frame gets its own message. After an hour without a matching report, the next occurrence opens a new message.

The [Hosted owner console](../../development/owner-console.md) groups reports in PostgreSQL by operation, surface, HTTP method and status, error category, error kind and provider. It stores a hash of the installation ID to count affected installations separately from occurrences. Repeated snapshots of a reporting window count only increases. If storage fails, the receiver responds with HTTP 503. Discord delivery remains best effort.

Resolving a diagnostic silences matching reports from the same and older stable releases, including reports from other installations. Their counts still update. A newer release can reopen the issue without restarting alerts for old versions. A custom build newer than the receiver can only silence its exact version. Development builds with a known Git revision use its short hash.

Expired credentials, provider rate limits, temporary provider outages and incompatible database versions start as resolved. Three different installations reporting the same condition within an hour trigger an alert. After resolution, only observations since that decision count toward the threshold. A failed schema migration still alerts immediately. Its operation can include the migration number and an allowlisted failure category. SQL, paths and database messages stay in local logs.

The receiver keeps Discord message grouping in memory per web process. Restarting a reporting installation keeps the group if its installation ID persists. Restarting the receiver clears its groups. Delivery is best effort. A failed write is retried at the next update interval while the group is active. Every incoming report still counts against the quotas.

## User feedback

[User feedback](feedback.md) has a separate setting. On self-hosted instances, signed-in users can send a report to the OpenPost team on Discord by default. The form shows the recipient and lets users choose whether to include a screenshot or diagnostics. Operators can set their own destination or turn off the form.
