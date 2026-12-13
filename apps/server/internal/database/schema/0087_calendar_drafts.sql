-- Match publicationCalendarOccurrenceSQL without indexing undated drafts.
DROP INDEX publications_workspace_calendar_idx;
CREATE INDEX publications_workspace_calendar_idx ON publications (
    workspace_id,
    (CASE WHEN status = 'published'
          THEN COALESCE(actual_run_at, scheduled_at, updated_at, created_at)
          ELSE scheduled_at END),
    id
) WHERE status IN ('draft', 'scheduled', 'publishing', 'published')
    AND (status <> 'draft' OR scheduled_at IS NOT NULL);
