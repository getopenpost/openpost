-- Working notes and sources belong to Workspace editors. Only explicit handoff
-- creates a publication. A date here never schedules delivery.
CREATE TABLE scratchpad_items (
    id text PRIMARY KEY,
    workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    text text NOT NULL,
    source_url text NOT NULL,
    source_author text NOT NULL,
    source_excerpt text NOT NULL,
    planned_date date,
    draft_text text NOT NULL,
    voice_profile_id text REFERENCES voice_profiles(id) ON DELETE SET NULL,
    publication_id text UNIQUE REFERENCES publications(id) ON DELETE SET NULL,
    revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
    created_at timestamp without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (id, workspace_id)
);
CREATE INDEX scratchpad_recent_idx ON scratchpad_items (workspace_id, updated_at DESC, id);
CREATE INDEX scratchpad_planned_idx ON scratchpad_items (workspace_id, planned_date) WHERE planned_date IS NOT NULL;
CREATE INDEX scratchpad_voice_idx ON scratchpad_items (voice_profile_id) WHERE voice_profile_id IS NOT NULL;
CREATE INDEX scratchpad_text_idx ON scratchpad_items USING gin (
    openpost_search_document(text || ' ' || draft_text || ' ' || source_excerpt)
);

CREATE TABLE scratchpad_media (
    workspace_id text NOT NULL,
    item_id text NOT NULL,
    media_id text NOT NULL,
    position integer NOT NULL,
    PRIMARY KEY (item_id, media_id),
    FOREIGN KEY (item_id, workspace_id) REFERENCES scratchpad_items(id, workspace_id) ON DELETE CASCADE,
    FOREIGN KEY (media_id, workspace_id) REFERENCES media_attachments(id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX scratchpad_media_attachment_idx ON scratchpad_media (media_id);

CREATE TABLE scratchpad_references (
    workspace_id text NOT NULL,
    item_id text NOT NULL,
    reference_id text NOT NULL CHECK (reference_id <> item_id),
    position integer NOT NULL,
    PRIMARY KEY (item_id, reference_id),
    FOREIGN KEY (item_id, workspace_id) REFERENCES scratchpad_items(id, workspace_id) ON DELETE CASCADE,
    FOREIGN KEY (reference_id, workspace_id) REFERENCES scratchpad_items(id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX scratchpad_reference_target_idx ON scratchpad_references (reference_id);

-- When a post is deleted, keep independent notes and their tentative date.
-- A link created solely to put an existing draft on the plan has no other
-- material to retain. Remove it instead of leaving a blank entry.
CREATE FUNCTION scratchpad_unlink_post() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.text = '' AND NEW.draft_text = '' AND NEW.source_url = ''
       AND NEW.source_author = '' AND NEW.source_excerpt = ''
       AND NEW.voice_profile_id IS NULL
       AND NOT EXISTS (SELECT FROM scratchpad_media WHERE item_id = NEW.id)
       AND NOT EXISTS (SELECT FROM scratchpad_references WHERE item_id = NEW.id)
    THEN
        DELETE FROM scratchpad_items WHERE id = NEW.id;
    ELSE
        UPDATE scratchpad_items SET revision = revision + 1, updated_at = CURRENT_TIMESTAMP
        WHERE id = NEW.id;
    END IF;
    RETURN NULL;
END;
$$;

CREATE TRIGGER scratchpad_post_removed AFTER UPDATE OF publication_id ON scratchpad_items
    FOR EACH ROW WHEN (OLD.publication_id IS NOT NULL AND NEW.publication_id IS NULL)
    EXECUTE FUNCTION scratchpad_unlink_post();
