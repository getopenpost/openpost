# Account mentions and business reviews

Incoming mentions and Google Business reviews belong to Engagement. They can
exist without a Publication or Rendition. `engagement_items.kind` distinguishes
comments, mentions and reviews; `subject_json` stores normalized native reply
references or review context. Existing item IDs, account/remote identity, read
state, archive state and action receipts remain authoritative.

Account feeds use `engagement_account_sync_states`, separately from owned-post
comment checkpoints. A job reads at most three pages and persists each page,
continuation, notifications and Inbox journal atomically. Completed watermarks
advance only after exhaustion. Initial discovery retains the last 30 days;
subsequent scans overlap completed coverage by one minute. Interrupted cursors
survive budget exhaustion and failed later pages. Missing items never imply
deletion. Generation, current OAuth grant consent, feature activation and worker
lease fence commits. Page reads use stored state. X has no account-activity reader.

## Names

LinkedIn lists comments with only the ID of who wrote them, and allows a member's
name, handle and picture to be stored for 24 hours. `askForNames` runs after an
Inbox, Today or notification read, and queues one `engagement_names` job per
account for the people just shown without a name. The job asks for them in one
batch, and the Inbox journal announces the result. `engagement_items.author_known_until`
is when the answer ends, also for someone LinkedIn does not show.
`dataretention.PurgeLinkedInNames` blanks names after 23 hours. Never copy a name
for which `dataretention.ExpiringNames` is true into a notification, run or prompt.

## Replies on X

X bills each returned post and OpenPost limits reads per account and UTC day, so
one `engagement_sync` job covers up to 12 posts of an account in one search.
Reads are spread over the day. They take the newest posts first, and every fourth
one takes the older posts that waited longest. `x_engagement_read_budgets` holds
the allowance, the last and next read, and an unfinished result's next page.

`ListEngagementSyncStates` returns only problems someone can act on. A spent
allowance, a post that is gone and an outage of less than a day are left out. The
`replies` feed reports when an X account was last read and is read next.

Bluesky retains URI/CID reply roots and stable author DIDs. Mastodon excludes
direct visibility from Engagement and preserves visibility when replying.
Threads stores opaque continuation tokens, never upstream URLs containing
credentials. Account feature readiness includes the required read scopes.

Google reviews use full account/location/review resource names and require
`business.manage`. Verified locations may support reviews without supporting
local posts. Anonymous and rating-only reviews are valid. Customer reviews
cannot be deleted. An owner reply is one replaceable value, limited to 4096
UTF-8 bytes, with moderation state independent of submission acceptance.
Unknown moderation and policy values remain inspectable.

Review action jobs resume through their provider-write fence after a worker crash.
Review writes use durable admission and provider-write receipts, serializing
replacement and removal per review. Ambiguous writes reconcile through a read
before any resend. A short propagation window preserves just-accepted local
receipts against older listing echoes. Pending moderation is rechecked
independently of review update timestamps, after listing pages, at most two
reviews per job. Read reconciliation can record an accepted write after the
initiating actor loses edit permission; fresh writes still require permission.

The [v7 schema](backend.md#schema-and-upgrades) added account activity and native
identity in migrations 171 and 172. A Rendition is optional. Native identities
deduplicate Bluesky comments and mention notifications while preserving item IDs,
opaque reply references, comment foreign keys and receipts.

The job lease generation (v7 migration 173) increments on acquisition.
Heartbeats update only the liveness timestamp. Provider fences and local review
commits compare the acquisition generation, even when retry counters reset.
[PostgreSQL tests](testing.md) use an isolated database per test.
