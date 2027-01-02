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

Reports never contain user or workspace identities, post text, prompts, media URLs, credentials, raw provider responses, instance domains, request/response bodies, cookies, headers, or client IPs. Payloads are built from an allowlist; unknown fields are rejected. Browser reports include known error types, up to four compiled app script locations and the route template of the page, without function names, message text, project IDs or usernames. The first location is the first place in OpenPost's own code. The others are its callers, without Svelte's runtime. When no script location exists, the route template takes its place.

Known error types are recovered from typed errors, without reading their messages. A handler that writes a 5xx response without returning an error supplies only its HTTP method and status. The absence of an error type does not mean the request had no underlying error.

### Database startup

A `startup_failed` report uses the existing operation field. Older releases can send just `db_init` or `db_migrate`. Newer ones add a known reason, the migration number when available and a recognized PostgreSQL error code. For example, `db_migrate.schema_0117.duplicate_value.23505` means duplicate values blocked step 0117. The Owner console groups these failures by operation and shows the reason in the issue title. The report excludes database messages, addresses, names, queries and row values.

The sender makes at most one attempt per operation per UTC day, even across restarts. It creates a marker in a `.startup` directory beside `OPENPOST_DIAGNOSTICS_STATE_FILE` before sending. If it cannot create the marker, it skips the report. Keep this directory on persistent storage with the installation ID. The [startup guide](https://openpo.st/docs/self-hosting/startup) explains the local messages.

## Investigate a report

Compare the report's build with the current release and inspect changes since that version. Match its operation and UTC observation time against the reporting operator's local logs. Ask for the full local stack or error privately when the report lacks a known error type or points only to a route. An installation ID cannot identify its operator or grant access to their logs.

Counts show reporting installations with failures, not people or total self-hosted use. Quiet installations, opted-out installations, and failed deliveries are absent; one operator may run several installations.

These are privacy-limited reports, not anonymous telemetry: each installation generates a random installation ID, and the receiving infrastructure observes the connecting server's IP. See [what the receiver keeps about networks](#what-is-stored-about-networks).

## Coverage

- Uncaught browser exceptions and unhandled promise rejections. Chunk-load deployment skew is excluded because it has its own recovery. Cancelled work, skipped page transitions, layout notices from the browser and errors of browser extensions or other sites are not failures of OpenPost, so they are not reported.
- Unexpected API failures and panics, including Huma-generated 5xx responses the error hook never sees.
- Worker panics, failed publishing, media processing, and editor export failures, reported even when the terminal job state could not persist.
- First occurrence plus samples with counts for repeated background failures.
- Startup failures (database init, migrations) through an early boundary that works without the application database.
- Expected failures (expired credentials, rate limits, provider outages) as structured codes with counts.
- Validation errors, 404s, cancellations, arbitrary console output, and application logs are not reported.

Delivery never blocks application work: bounded in-memory queue, short timeouts, backoff, drop-when-full, and hourly caps. `SIGKILL` and abrupt shutdowns cannot be caught, so delivery is best-effort.

### Refused accounts

OpenPost pays for or configures some services itself: the AI provider, the mail service, file storage, Paddle, the server's Zernio key and the API credits of its X app. When one of them refuses that account or the credits are used up, OpenPost writes an ERROR line that starts with what refused, says what stops working and what to check, and carries `service` as `ai`, `mail`, `storage`, `billing`, `zernio` or `x`. A refusal that lasts is repeated at most once every 15 minutes per process and service.

Rate limits, short outages, a refused recipient, a declined prompt and a customer's own connection are not refusals of the account. File storage is the exception for outages: storage that cannot be reached is reported too.

Only a deployment that is its own receiver also sends a `service_refused` report, which opens an alert with high priority. Every other installation writes the log line and sends nothing, and a receiver rejects this code without first-party proof.

## Server logs

Search for the request ID in `http_request` events. Server errors include the available cause at ERROR level. Successful health probes and static assets are omitted. Set `OPENPOST_DEBUG_LOGGING=true` and restart to include routine job activity. Turn it off again after troubleshooting.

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
# official receiver.
OPENPOST_DIAGNOSTICS_INGEST_ENABLED=false
# Optional maintainer Discord webhook for alerts. Without it, reports appear
# only under Issues in the Owner console. Use the _FILE companion for a managed
# secret. Never commit this value.
OPENPOST_DIAGNOSTICS_DISCORD_WEBHOOK_URL=
```

Use the `_FILE` companions (`OPENPOST_DIAGNOSTICS_DISCORD_WEBHOOK_URL_FILE`) for managed secrets. Webhook URLs never appear in logs, API responses, or the repository.

## The official receiver

`POST /api/v1/diagnostics/ingest` accepts reports from any OpenPost instance when `OPENPOST_DIAGNOSTICS_INGEST_ENABLED=true`. It needs no account, because reporting instances hold none here. Strict schema validation and a 16 KB body cap apply to every report. What happens next depends on whether the report proves where it comes from.

|        | First-party                                                   | From the browser                                              | Unverified                                                    |
| ------ | ------------------------------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------- |
| Sender | The deployment that runs the receiver                         | People signed in to that deployment, through its server       | Everyone else, including all self-hosted instances            |
| Proof  | A signature that says the server saw the failure              | A signature that says the server passed the report on         | None                                                          |
| Limits | 30 reports a minute, 60 an hour per installation              | 60 reports an hour together, 30 an hour per installation      | 30 reports a minute together, 6 a minute per network          |
| Effect | Opens, updates and reopens issues, and sends Discord messages | Opens, updates and reopens issues of its own, without Discord | At most one labeled issue and one Discord message per failure |

Each web process counts these limits itself. The three kinds share none of them, so a flood of one cannot hold back the others.

### First-party reports

When `OPENPOST_DIAGNOSTICS_RECEIVER_URL` has the same origin as `OPENPOST_PUBLIC_URL`, OpenPost signs the exact body and the current time with a key derived from `OPENPOST_JWT_SECRET`. No setting is needed. It never sends the signature to another origin or through a redirect. The receiver accepts a signature for five minutes. A report with a wrong, missing or expired signature counts as unverified.

The first actionable report opens a Discord message. Matching reports from the same installation update its count and observation times in place at most once every ten minutes. A different build, operation, error, provider, driver or top stack frame gets its own message. After an hour without a matching report, the next occurrence opens a new message.

### Reports from the browser

A signed-in browser reports to its own OpenPost server, which accepts only the two codes a browser can observe, `browser_uncaught` and `browser_unhandled_rejection`. One person can send 10 reports an hour. The server sends them on from a queue of their own, at most 30 an hour, after everything it observed itself.

At its own receiver, the server signs these reports with a different key. That signature proves which deployment passed the report on, not that the server saw the failure. One report is enough to open an issue, because browser errors often start with one person. The issue has the source **Browser errors**, normal priority and no Discord message, and automatic priority never reviews it. On every other receiver these reports count as unverified.

### Unverified reports

Anyone can send a report to a public address, so the installation ID, build and counts in it are claims. The receiver does not use them for limits or trust. A failure becomes an issue only when three separate networks report it on the same UTC day. Expired credentials, provider rate limits, temporary provider outages and incompatible database versions need three networks within an hour. At most five new unverified issues open each day.

The issue has the source **Unverified**, never a priority above normal, and one Discord message that says the sender is unknown. Later reports only raise its counts. Once you resolve it, it stays resolved until you reopen it. Unverified reports never create, change, reopen or resolve an issue from another source, and automatic priority never reviews them.

### What is stored about networks

A network is the sender's IP address after trusted proxies, shortened to a `/24` for IPv4 or a `/48` for IPv6. For unverified reports the receiver stores a keyed hash of the network beside the failure it reported and the time. The key changes every UTC day, so hashes of two days cannot be matched. An hourly cleanup deletes each row a day after its last report, and instance backups leave the table out. The shortened address itself stays in memory for rate limits. Access logs of the receiving infrastructure are separate.

### How issues are grouped

The [Hosted owner console](../../development/owner-console.md) groups first-party and browser reports in PostgreSQL by operation, surface, HTTP method and status, error category, error kind and provider. For a browser error, the operation is the first place in OpenPost's own code. The page's route template and the callers appear in the issue but never split it. Reports from older versions have neither and join the same issue when they name the same place. The console stores a hash of the installation ID to count affected installations separately from occurrences. Repeated snapshots of a reporting window count only increases. If storage fails, the receiver responds with HTTP 503. Discord delivery remains best effort.

Resolving a first-party diagnostic silences matching reports from the same and older stable releases, including reports from other installations. Their counts still update. A newer release can reopen the issue without restarting alerts for old versions. A custom build newer than the receiver can only silence its exact version. Development builds with a known Git revision use its short hash.

Expired credentials, provider rate limits, temporary provider outages and incompatible database versions start as resolved. Three different installations reporting the same condition within an hour trigger an alert. After resolution, only observations since that decision count toward the threshold. A failed schema migration still alerts immediately. Its operation can include the migration number and an allowlisted failure category. SQL, paths and database messages stay in local logs.

The receiver keeps Discord message groups and delivery status in memory per web process. Restarting a reporting installation keeps the group if its installation ID persists. Restarting the receiver clears its groups. Every incoming report still counts against the limits of its kind.

### When Discord alerts stop

Check **Settings → OpenPost → Today** and open **Issues** for missed reports. The optional `alert_delivery` field on `GET /api/v1/ready` and the owner overview reports the same problem. An alert delivery failure alone leaves the process ready.

- `rejected` means Discord refused the webhook. Create a new webhook, update `OPENPOST_DIAGNOSTICS_DISCORD_WEBHOOK_URL` or its secret file and restart the web process. It stops calling the rejected webhook until restart. If you no longer want Discord alerts, remove the setting instead; reports still appear under **Issues**.
- `retrying` means delivery is delayed. The receiver retries active first-party groups after a minute, doubling the delay up to 30 minutes and respecting any longer wait Discord requests. A successful write clears the warning.

If only the previous message disappeared, the receiver posts a replacement with the current count. Stored issues remain available after the in-memory group expires.

## User feedback

[User feedback](feedback.md) has a separate setting. On self-hosted instances, signed-in users can send a report to the OpenPost team on Discord by default. The form shows the recipient and lets users choose whether to include a screenshot or diagnostics. Operators can set their own destination or turn off the form.
