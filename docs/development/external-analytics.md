# External post analytics

Analytics can track posts a connected account published outside OpenPost. The owner is `services/analytics`. It shares provider readers and published identity matching with [native post imports](native-post-imports.md). Its history choice, checkpoints, jobs and data are independent of the Imported posts library.

## Start a scan

A Workspace editor can change the account's history choice or submit a post link. Viewers can inspect progress. The three MCP operations are `configure_external_analytics`, `track_external_post` and `get_external_analytics`. The corresponding API operations use `/analytics/external/{account_id}` and its `/track` subresource.

A link starts manual tracking if tracking was off. The worker compares the permalink locally with the connected account's verified listing. It never requests the submitted URL. Only a matching link can select an older post outside the configured window. Disabling collection cancels pending links, fences outstanding results and retains prior measurements subject to provider expiry.

Direct connections require both a configured native reader and content analytics, including their granted scopes. X discovery is disabled. Managed connections use [Zernio's account listing](https://docs.zernio.com/v2/external-posts/list-team-external-posts) and [post metrics](https://docs.zernio.com/v2/metrics/get-post-metrics), checking the account, profile and network. A provider can return less history than requested.

## Resume and measure

The analytics sweep queues one active `analytics_external_sync` job per account. A run reads one page and measures up to eight due posts. The worker reserves up to ten listing reads and 100 post measurements per account per UTC day. A measurement can require multiple HTTP requests. Changed settings do not reset the counters. Backoff and pagination survive worker restarts.

Each page and its checkpoint commit together. The original filter stays fixed until pagination ends, including when a link matches before the last page. A new automatic cycle starts near the previous cycle's start so posts published during a scan are still eligible. OpenPost delivery identifiers, aliases and ambiguous in-flight writes are checked before storing results.

The original publication date determines inclusion in the selected window. The first measurement of an older post is a baseline. Later snapshots show changes since observation began. External results use `reference.type = external` and `external_post_id`. They cannot enter publishing, repurposing, send counts or streaks. YouTube metadata, metrics and snapshots expire independently under the existing cache policy.
