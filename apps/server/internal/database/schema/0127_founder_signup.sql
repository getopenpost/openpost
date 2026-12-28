-- Only a newly verified signup can opt a conversation into a named starter.
-- Older threads and ordinary founder outreach never acquire this marker.
ALTER TABLE founder_conversations ADD COLUMN signup_state text NOT NULL DEFAULT ''
    CHECK (signup_state IN ('', 'waiting', 'queued'));
