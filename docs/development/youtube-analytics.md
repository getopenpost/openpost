# YouTube analytics

OpenPost treats a YouTube channel or a single video as the boundary for displaying provider measurements. A shared Workspace gives no evidence that YouTube recognizes a single licensed content owner. OpenPost assumes no additional permission for derived metrics.

[YouTube API Services Developer Policies](https://developers.google.com/youtube/terms/developer-policies/) sections III.E.2, III.E.4(h) and III.L informed this decision. This review covers analytics aggregation and derived metrics only. It does not establish YouTube approval or verify other policy requirements.

## Reporting behavior

- Channel and video rows retain provider values, metadata and collection times. The video visibility value is the video's reported view count. OpenPost calculates no engagement total or subscriber change for YouTube. The required numeric engagement field stays at its default value and clients display it as unavailable.
- The adapter requests one video per measurement. It preserves YouTube's own reporting-period totals and averages with their units. It rejects requests for multiple videos.
- Single-channel daily reports come from YouTube Analytics `dimensions=day` rows (`views`, `estimatedMinutesWatched`, `subscribersGained`, `subscribersLost`, `likes`, `comments`, `shares`) stored in `analytics_account_daily_reports` during account sync. `GET /api/v1/analytics` projects `account_daily_report` only when a single account is selected, never when multiple channels or networks are in scope. Every daily value is returned verbatim without OpenPost-computed range totals, net subscriber differences, engagement sums, or period-over-period changes, and every stored row expires under the 22-day `PurgeYouTube` cache limit or on channel disconnect.
- OpenPost counts published variants and posts from its own records, including YouTube destinations. Totals for provider metrics, daily changes, comparisons, highlights and insights exclude YouTube figures, including when a filter selects only YouTube.
- Exports keep individual measurements in Posts and Accounts. Grouped reports retain OpenPost post counts and leave unsupported measurements blank.

The mixed-provider regression in `apps/server/internal/services/analytics/youtube_metrics_test.go` checks the same publication on two networks. The Chromium network profile test checks the web comparison controls.
