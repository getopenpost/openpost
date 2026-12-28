# External post analytics

Analytics can track posts a connected account published outside OpenPost. The owner is `services/analytics`. It shares provider readers and published identity matching with [native post imports](native-post-imports.md). Its history choice, checkpoints, jobs and data are independent of the Imported posts library.

## Start a scan

A new connection queues a one-time eligibility check. The worker starts 90 days of history only if analytics and post reads are available and no tracking choice exists. A Workspace editor can change the account's history choice or submit a post link. Viewers can inspect progress. The three MCP operations are `configure_external_analytics`, `track_external_post` and `get_external_analytics`. The corresponding API operations use `/analytics/external/{account_id}` and its `/track` subresource.

A link starts manual tracking if tracking was off. The worker compares the permalink locally with the connected account's verified listing. It never requests the submitted URL. Only a matching link can select an older post outside the configured window. Disabling collection cancels pending links, fences outstanding results and retains prior measurements subject to provider expiry.

Direct connections require both a configured native reader and content analytics, including their granted scopes. Direct X on Cloud uses a separate metered timeline reader. Backfill is capped at four pages per UTC day. Successful measurements refresh at most once per day. It requires the workspace X budget, analytics access and explicit `allow_paid_reads` on enable. The worker reserves five post reads before a timeline page and one before a separate measurement. The Imported posts library cannot use this reader. Managed connections use [Zernio's account listing](https://docs.zernio.com/v2/external-posts/list-team-external-posts) and [post metrics](https://docs.zernio.com/v2/metrics/get-post-metrics), checking the account, profile and network. A provider can return less history than requested.

## Resume and measure

The analytics sweep queues one active `analytics_external_sync` job per account. Each run can advance one history page and make up to eight measurement requests. Bluesky groups up to 25 IDs per request and TikTok up to 20. Each account has 32 history read units, 24 recent read units and 100 measurement requests per UTC day. An independent check of the first page every three hours keeps new posts visible during backfill. X skips these extra checks. Eligible Instagram Stories use their own cursor and share the recent allowance. A measurement can require multiple HTTP requests. Changed settings do not reset the counters. Backoff and pagination survive worker restarts.

Each page and its checkpoint commit together. The original filter stays fixed until pagination ends, including when a link matches before the last page. A link added during pagination can match a remaining page. Unmatched new links get a full scan before being marked missing. The next cycle overlaps the last one by six hours, or 24 hours for Instagram, without crossing the selected start time. OpenPost delivery identifiers, aliases and ambiguous in-flight writes are checked before storing results.

The original publication date determines inclusion in the selected window. The first measurement of an older post is a baseline. Later snapshots show changes since observation began. External results use `reference.type = external` and `external_post_id`. They cannot enter publishing, repurposing, send counts or streaks. YouTube metadata, metrics and snapshots expire independently under the existing cache policy.
