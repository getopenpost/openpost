-- A corrected copy of a partly failed post remembers the post it came from, so it can
-- never send again to a destination that post already reached.
ALTER TABLE publications
    ADD COLUMN corrects_publication_id text REFERENCES publications (id) ON DELETE SET NULL;
CREATE INDEX publications_corrects_idx ON publications (corrects_publication_id)
    WHERE corrects_publication_id IS NOT NULL;
