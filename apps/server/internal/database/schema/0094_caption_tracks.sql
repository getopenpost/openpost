-- Keep the original caption role for single-track uploads already in flight.
ALTER TABLE rendition_media_delivery_relations
    DROP CONSTRAINT rendition_media_delivery_relations_role_check,
    ADD CONSTRAINT rendition_media_delivery_relations_role_check
        CHECK (role IN ('cover', 'thumbnail', 'caption') OR role ~ '^caption:[0-9]+$');
