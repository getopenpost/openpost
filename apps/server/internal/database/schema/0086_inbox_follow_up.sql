-- A Workspace-shared follow-up flag, independent of read and archive state.
ALTER TABLE engagement_items ADD COLUMN follow_up_at timestamptz;
CREATE INDEX engagement_items_workspace_follow_up_idx
    ON engagement_items (workspace_id, follow_up_at)
    WHERE follow_up_at IS NOT NULL;
