# Analytics Architecture

Analytics is an optional platform feature, not part of the core publishing adapter. Publishing, analytics, comments, and inboxes use separate interfaces so a network can support only the features its API allows.

This page is for contributors changing analytics collection, storage, or presentation boundaries.

## Boundaries

`platform.AnalyticsAdapter` is optional and declares account and OpenPost-managed content support plus required scopes. Its methods return normalized counters. Missing keys mean “not reported”; zero means the provider returned a measured zero. Every metric carries a unit, aggregation meaning, provider source, and reporting period where applicable.

OpenPost tracks its published renditions. New eligible accounts start with 90 days of external history. Editors can change the window or turn tracking off. Discovery requires both an authorized listing and a metrics reader. Links are matched against the connected account's verified listing and never fetched. Direct Telegram channels receive new posts through authenticated bot updates only. Direct X discovery requires paid-read consent and a workspace spending limit. See [external analytics](external-analytics.md). The publishing `platform.Adapter` remains unchanged. `platform.CommentAdapter`, `platform.EngagementAdapter`, and `platform.MessagingAdapter` stay separate from analytics. Each read path has its own access checks, cursors, data limits, and audit records.

For direct LinkedIn and Threads connections, Analytics requests reposts with their own post IDs. Only the connected author's repost can supply metrics. The original post is never an alias for the repost. The read-only imported posts library still excludes reposts.

Discovery and reporting check the same published post and thread segment IDs. For Facebook, Threads, Instagram and LinkedIn, a matching network post ID in the same workspace identifies an OpenPost delivery even when the connection has changed. A disconnected account keeps its historical measurements. Account names never establish identity.

## Persistence

- `analytics_account_snapshots` stores immutable normalized account measurements.
- `analytics_account_daily_reports` stores per-account, per-day provider report rows (such as YouTube Analytics `dimensions=day` reports) keyed by `(social_account_id, report_date)` with `captured_at` for provider cache retention.
- `analytics_rendition_snapshots` stores one total per published Rendition. Thread segment IDs are collected together and OpenPost's own replies are removed from reply totals.
- `analytics_external_settings` owns the history window, generation, cursor and read budgets. `analytics_external_links` stores link requests. `analytics_external_posts` and `analytics_external_snapshots` keep original publication dates and observations separate from authored publications. The first reading of an older post establishes a baseline.
- `analytics_telegram_reactions` keeps the latest absolute reaction count per connected channel and message. The webhook binds the destination before enqueueing. The worker verifies the same active connection and analytics permissions again before recording an update.
- `analytics_sync_states` stores the latest metrics, collection status, safe error code, last attempt and success, next due time, and unchanged streak.

Snapshots include workspace and provider identity for scoped queries and deletion. Raw provider payloads, remote media, access tokens, bot credentials, and webhook secrets are intentionally discarded.

## Jobs and cadence

The worker handles `analytics_sweep`, `analytics_account_sync`, `analytics_rendition_sync` and `analytics_external_sync`. A partial unique job index prevents duplicate active work for the same subject. The sweep runs every 15 minutes, queues only due subjects, and always schedules its successor.

Explicit Workspace refreshes can collect published renditions of any age through the existing permission, readiness, deduplication, and rate-limit gates. Background collection retains its seven-day eligibility window.

Account checks start on a daily cadence. Rendition checks use 1, 3, 12, and 24 hour bands until day 7. Repeated unchanged results can increase the current interval to 8× its base cadence. Stored backoff and `Retry-After` apply to scheduled and manual refresh alike.

Permission and unsupported states do not consume provider quota. OpenPost re-evaluates them during sweeps so reconnects and newly added adapter support recover without manual database changes. Rate limits preserve the last successful values and use the provider's retry hint when available.

The sweep uniqueness rule applies to pending sweeps. A running sweep can queue its successor, and worker recovery marks a stale running sweep complete when that successor already exists. Do not broaden the sweep index to pending and processing rows without changing this lifecycle.

## API and UI

`GET /api/v1/analytics` reads stored data only. The account, sort, range, and offset are bound into the opaque next cursor. It returns typed references for OpenPost publications and external posts, metric metadata, and server-owned insights calculated before content pagination. Account growth remains explicitly account-wide. Page reads never call a provider.

`POST /api/v1/analytics/refresh` requires editor access and reconsiders collection without bypassing provider gates. `POST /api/v1/analytics/repurpose` accepts a Workspace ID, discriminated content reference, and range in the request body. It recomputes bounded evidence and returns a fresh local composer handoff without writing a Publication, changing the source, or calling an AI provider.

The API preserves engagement and exposure types. The frontend and mobile declarations are regenerated from Huma through OpenAPI. MCP exposes `get_external_analytics`, `configure_external_analytics` and `track_external_post` through the same workspace permissions and account settings as the web app. When `updates_only` is true, only automatic tracking with zero history days or turning tracking off is valid.

## Reporting windows

Overview, exports, and repurpose evidence share the same range contract. `days` accepts 7, 30, 90, 365, or 0 for all time. Existing requests still default to 30 days. A custom range supplies both `from` and `to` as inclusive workspace calendar dates and takes precedence over `days`. The server resolves an inclusive start and exclusive end, caps the interval at the current time, and rejects incomplete, inverted, or invalid dates. Pagination binds the requested dates as well as the preset and account.

All time begins at the earliest stored published post or analytics snapshot in the Workspace. It does not initiate provider history reads. Published-content inventory follows its original publication time; trends include only measurements captured within the selected interval. Lifetime counters and account-wide current measurements retain their existing scope labels, so choosing a historical interval never relabels a lifetime total as activity during that interval. Exports use the resolved interval, and the web URL preserves the selected preset or custom dates.
