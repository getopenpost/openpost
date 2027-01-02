# Background Jobs

This page is for contributors changing durable background work.

OpenPost uses durable background jobs stored in the configured database.

## Why

- Publishing must survive process restarts
- Scheduled work should not disappear when an HTTP request ends
- Simple deployments should not need Redis

## Guidance

If a feature must continue after the request completes, put it in the jobs table instead of launching an unmanaged goroutine.

## Creating jobs

Create every job with `jobregistry.Enqueue` from the service that owns the work, inside the transaction that records the work's own state. The registry owns each kind's retry policy, lane, deadline and dedupe identity:

- Kinds with a registered identity (`publish_publication`, `publication_build`, `repurpose_suggestions`, `bot_ingress`, `media_cleanup`) derive it from the payload. A delivery job is keyed by its authorization batch and destination, so one authorization never has two active delivery jobs.
- Other kinds pass `Spec.Identity` when they need one. `Spec.Coalesce` turns a conflict with an active job into a no-op that reports `created=false`.
- `Spec.ID` fixes the job ID when a receipt, delivery row or response must name the job first.

Add a new kind to `internal/jobregistry/definitions.go`, with a lane and deadline when the defaults do not fit.

## Lanes, deadlines and leases

A worker claims its lane's kinds one at a time, so a kind that can take minutes never shares a lane with work that has a time to keep or that somebody waits on. `jobregistry.Lanes` lists every lane with its worker count, and the process starts exactly those workers:

| Lane                             | Runs                                                                                            |
| -------------------------------- | ----------------------------------------------------------------------------------------------- |
| `general`                        | Short work: sweeps, token refresh, emails, webhooks, scheduled account checks                   |
| `publish` (12 workers)           | One destination of one post per job, so destinations due at the same minute go out side by side |
| `inbox_collection`, `inbox_send` | Messages, and the replies and review actions people send                                        |
| `collection`                     | Analytics, comments, account activity and imports, read page after page                         |
| `workflows`                      | Workflow polls and runs, which may call HTTP services and AI                                    |
| `crossposts` (2 workers)         | Noticing new posts on watched accounts, and copying them with their files                       |
| `planning`                       | AI planning runs a person waits on                                                              |
| `build`                          | Publication builds, clip suggestions and generated images                                       |
| `media_verify`                   | Hashing large uploads, up to 16 GiB                                                             |
| `upkeep`                         | Media probes, media cleanup and storage deletion                                                |
| `comment_triage`                 | Optional model calls about public comments                                                      |

A job that covers many items (a sweep, a storage deletion) processes all of them and returns the joined errors. One failing item never keeps the ones after it.

## One delivery job per destination

Scheduling, publishing now and retrying create one `publish_publication` job for each destination, with its own run time, attempts, deadline and lease. A network that asks for a check in a minute gets it in a minute, whatever the post's other networks need. Never give two destinations one job.

- The newest publish authorization of a destination names the job that owns it (`publicationauth.JobTargets`).
- The post's status is derived from its destinations and their jobs in one place, `lifecycle.LoadPublicationState`, while the caller holds the publication row. The result notice waits until no destination is under way.
- Anything that writes both locks the publication row first, then the job. The full order is organizations, publications, jobs, renditions, social accounts.
- Jobs queued by releases up to 9.35 name no destination. `publisher/shared_job.go` splits them into destination jobs when they run.

An HTTP request must not wait on AI work that can approach 100 seconds, because Hosted's proxy closes a response that sends no byte for that long. Admit such work as a job the client polls (`services/planningruns` for short planning results, `services/mediauploadverify` for reading a large uploaded object, polled by repeating media upload completion). Interactive work bound to an open browser editor streams progress instead (the editor assistant).

Every attempt runs with its kind's deadline (`jobregistry.Timeout`, 10 minutes by default). The heartbeat renews the lease only until that deadline. A job that ignores cancellation is abandoned after a short grace period: its lane moves on, and its lease expires for recovery. A heartbeat that finds the lease taken by another worker, or that has not confirmed a renewal for most of the stale window, cancels the running attempt. Failure side effects, such as a destination's shown retry time, commit only with the lease-fenced job update.

Every 30 seconds, each lane recovers jobs whose leases are older than `jobregistry.StaleProcessingAge` (15 minutes). Recovery fences interrupted provider writes first. Publication jobs go through `services/publishrecovery`, which checks their authorization before making them available again. A job that cannot safely resume gets a visible reason and does not block other jobs.

Returning an interrupted job to `pending` counts one attempt. To allow for restarts, the worker can lose two attempts even when the job normally allows fewer than three. At `max(max_attempts, 3)`, the next worker claims the job only to record the final failure and settle its owner's records. It never runs the work again. Recurring jobs reset their counter and wait for the next scheduled run. Ordinary failures still use `max_attempts`.

Job payload workspace scoping queries PostgreSQL `JSONB` payloads directly.

## Retention

The general lane's maintenance loop prunes finished jobs hourly, by their last run time. Completed jobs are kept for 30 days and failed jobs for 90 days, because the Posts page lists failed delivery jobs. Completed runs of recurring collection, sweep and maintenance kinds (`recurringJobTypes` in `jobregistry/retention.go`) are kept for 48 hours: they repeat every few minutes and their outcome lives in the owning sync state. Pending and processing jobs are never pruned. Publications, renditions, lifecycle events, authorization receipts and provider write attempts keep the durable record of each post.

The same hourly run deletes expired and used short-lived credentials, such as pending account selections, sign-in challenges and authorization codes. `services/secretlifecycle/register.go` holds the rule for each table. One failing table does not stop the others.

## Checking old Instagram failures

`instagram_recheck` corrects posts that earlier releases recorded as failed although Instagram had published them. It starts an hour after startup, runs one chain per account in the collection lane, and looks up each failed `media_publish` of the last 28 days once. A post it finds becomes published; anything else stays as it was. It only reads from Instagram. `services/publishrecheck` owns it, and can be removed once no supported upgrade starts from a release that made the mistake.

## Inspecting Jobs

- Use `GET /api/v1/jobs?limit=50` for the operator-facing job feed, then pass `X-Next-Cursor` as `cursor` for the next page.
- The response body stays a raw job array for existing clients.
- The first page reports `X-Total-Count`; cursor pages report 0 and use `X-Has-More`. `offset` paging remains for existing clients.
- The CLI mirrors this with `openpost jobs list --limit 50 --offset 50`.

## Failure reports

A failed job keeps its outcome in the owning feature and job history. All job kinds use the same classification for worker diagnostics and terminal exception telemetry. The latter runs only after the terminal state commits. A panic or an unexpected persistence or execution failure still needs investigation.

| Job                       | Failure                                                                 | Diagnostics | Exception        |
| ------------------------- | ----------------------------------------------------------------------- | ----------- | ---------------- |
| Any                       | Panic, lost worker, unexpected internal error                           | Yes         | Yes, if terminal |
| Any                       | Intentional cancellation or waiting for a lease                         | No          | No               |
| Provider jobs             | Rate limit or temporary outage                                          | Count only  | No               |
| `refresh_token`           | Expired authorization                                                   | No          | No               |
| `publish_publication`     | Network refused the content or denied permission                        | No          | No               |
| `publish_publication`     | Reconciliation expired with delivery uncertain                          | Yes         | Yes              |
| `engagement_account_sync` | Collection deadline                                                     | No          | No               |
| `notification_email`      | Email sender returned an error                                          | No          | No               |
| `publication_build`       | Unavailable source, model rejection, unusable output or rejected review | No          | No               |
| `billing_paddle_webhook`  | Checkout waiting for a subscription                                     | No          | No               |
| `billing_paddle_webhook`  | Missing Paddle settings or a refused API key                            | Yes         | Yes              |

When a service refuses OpenPost's own account, its client tells the operator through `Reporter.ServiceRefused`, separately from the job that met the refusal. This covers the AI provider, the mail service, file storage, Paddle, the server's Zernio key and the API credits of its X app. A mail job keeps whether the service refused the account or the message, or did not answer, never what the service wrote. See [Refused accounts](../reference/configuration/diagnostics.md#refused-accounts).

A permanent grant refresh failure records the reconnect notice for each active sibling account in the same transaction as the account warning. Each connector and Workspace administrator gets one notice per account until recovery. The existing email preference applies.

## Reply collection outcomes

The account activity job has 45 seconds. The service uses a shorter deadline for each collection and commits completed activity pages with their cursor. A timeout uses the ordinary bounded retry policy so other accounts get a turn.

A successful `engagement_sync` job means the collection outcome was saved. It does not prove the provider returned replies. Collection cadence and provider backoff belong to `engagement_sync_states`, rather than a second queue retry loop.

Inspect `sync_states` in `GET /api/v1/engagement?workspace_id=...` for each post's status, error code and next collection time. A successful provider read clears that post's error, including when no new replies exist. Other failed posts retain their state.

Worker logs report failed collection with the rendition, account, platform, recovery status, stable provider code, and bounded subcode or trace ID when available. They never include provider response text, request URLs or credentials. Meta permission and expired-token codes require account recovery, even when Graph reports HTTP 400.

## Public comment triage

Workspace admins opt in under Settings → General → Inbox. The activation time gates both first collection and the provider timestamp when available. Disabling triage stops pending assessments and removes labels from view. Enabling it again starts a new window.

Each worker process handles one `engagement_comment_triage` job at a time in a dedicated lane. Each Workspace can reserve 100 assessments per UTC day and 1,000 per UTC month. Reservations expire at midnight UTC and count toward the monthly limit even if the request fails. Toggling the setting preserves both counts. Inspect `decision_ai_calls` for feature `inbox_comment_triage` to see dispatched attempts. Jobs contain identifiers and a fingerprint, never the author or comment text.

The decision provider receives only the public author name and comment text. The worker asks for intent, reply need and spam probability together. It flags suspected spam at 0.98 or higher. A correction applies to the item across edits. Neither assessment nor correction changes provider moderation, read status or notifications.
