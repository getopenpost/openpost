-- Segment positions are unique per Publication and per Rendition. A unique
-- index is checked row by row, so reordering a thread had to move every
-- segment to a negative position first. Deferred unique constraints are
-- checked at commit instead: a transaction may pass through duplicate
-- positions while it reorders, and a commit that leaves two segments at one
-- position still fails with a unique violation.
DROP INDEX publication_segments_position_idx;
ALTER TABLE publication_segments
	ADD CONSTRAINT publication_segments_position_idx UNIQUE (publication_id, position)
	DEFERRABLE INITIALLY DEFERRED;

DROP INDEX rendition_segments_position_idx;
ALTER TABLE rendition_segments
	ADD CONSTRAINT rendition_segments_position_idx UNIQUE (rendition_id, position)
	DEFERRABLE INITIALLY DEFERRED;
