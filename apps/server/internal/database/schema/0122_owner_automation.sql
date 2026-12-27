-- Keep the source's severity separate from an automated or manual decision.
ALTER TABLE owner_issues ADD COLUMN source_priority text NOT NULL DEFAULT 'normal';
UPDATE owner_issues SET source_priority = priority WHERE priority <> 'normal';
UPDATE owner_issues SET priority_override = true, source_priority = 'normal'
WHERE (source = 'manual' OR (source = 'feedback' AND category = 'manual'))
  AND (priority_override OR priority <> 'normal');

-- No customer content is stored in this input. Older, advisory reviews do
-- not count as automatic triage, so their signal stays NULL.
ALTER TABLE owner_ai_reviews
    ADD COLUMN signal jsonb,
    ADD COLUMN attempts integer NOT NULL DEFAULT 0;

-- A single public repository. Commit the cursor with each imported page.
CREATE TABLE owner_github_sync (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    page integer NOT NULL DEFAULT 1,
    started_at timestamptz,
    synced_at timestamptz,
    retry_at timestamptz
);
