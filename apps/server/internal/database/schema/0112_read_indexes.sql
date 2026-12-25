-- Indexes for the inbox, search, Today and Analytics. Comment collection
-- rewrites last_seen_at on every pass, so no index may contain it: that would
-- turn each of those updates into a write to every index on the table.

-- The newest comments of the inbox, and its unread count.
CREATE INDEX engagement_items_inbox_active_idx
    ON engagement_items (workspace_id, (COALESCE(remote_created_at, created_at)) DESC, created_at DESC, id DESC)
    INCLUDE (platform, read_at, deleted_at)
    WHERE NOT is_ours AND archived_at IS NULL;

-- The replies under one comment.
CREATE INDEX engagement_items_parent_reply_idx
    ON engagement_items (workspace_id, social_account_id, parent_remote_id, (COALESCE(remote_created_at, created_at)), id)
    WHERE parent_remote_id <> '';

-- Search for common words, newest first. Rare words use the text indexes.
CREATE INDEX engagement_items_search_recent_idx
    ON engagement_items (workspace_id, (COALESCE(remote_created_at, created_at)) DESC)
    WHERE deleted_at IS NULL;
CREATE INDEX publications_workspace_occurred_idx
    ON publications (workspace_id, (COALESCE(actual_run_at, scheduled_at, created_at)) DESC);

-- Comments that arrived, and were answered, in a week.
CREATE INDEX engagement_items_workspace_external_created_idx
    ON engagement_items (workspace_id, created_at)
    WHERE NOT is_ours;
CREATE INDEX engagement_items_workspace_external_replied_idx
    ON engagement_items (workspace_id, replied_at)
    WHERE NOT is_ours AND replied_at IS NOT NULL;

-- The last message of each conversation.
CREATE INDEX direct_messages_conversation_latest_idx
    ON direct_messages (conversation_id, (COALESCE(remote_created_at, created_at)) DESC, created_at DESC, id DESC)
    INCLUDE (direction)
    WHERE deleted_at IS NULL;

-- Posts published in a range, and the last sync of a workspace.
CREATE INDEX publications_workspace_published_at_idx
    ON publications (workspace_id, (COALESCE(actual_run_at, updated_at)))
    WHERE status = 'published';
CREATE INDEX analytics_sync_states_workspace_last_success_idx
    ON analytics_sync_states (workspace_id, last_success_at DESC)
    WHERE last_success_at IS NOT NULL;

-- One workspace's measurements side by side, newest first per destination.
CREATE INDEX analytics_rendition_snapshots_workspace_rendition_captured_idx
    ON analytics_rendition_snapshots (workspace_id, rendition_id, captured_at DESC, id DESC);
DROP INDEX IF EXISTS analytics_rendition_snapshots_rendition_workspace_captured_idx;
