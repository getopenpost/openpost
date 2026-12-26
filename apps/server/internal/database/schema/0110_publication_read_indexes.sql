-- Read indexes for Posts list, Today drafts, and Today repeats, plus removal
-- of exact duplicate indexes on publications, renditions, social_accounts, and
-- draft_revision_changes.
--
-- Lock profile (this migration runs in one transaction via applySchemaFile):
-- 1. CREATE INDEX statements run first, taking SHARE on publications (allows
--    concurrent SELECT; blocks writes while building).
-- 2. DROP INDEX statements run last so ACCESS EXCLUSIVE is held only briefly
--    right before COMMIT rather than across index builds.
-- 3. For any duplicate unique index that still backs a composite foreign key
--    (possible on incrementally upgraded v7 databases), the DO block drops
--    that foreign key (SHARE ROW EXCLUSIVE on child and parent), drops the
--    duplicate index, re-adds the foreign key NOT VALID against the surviving
--    unique index (SHARE ROW EXCLUSIVE, no scan), and runs VALIDATE CONSTRAINT
--    (SHARE UPDATE EXCLUSIVE on child, ROW SHARE on parent). On fresh v8 and
--    dump-restored databases, zero foreign keys reference the dropped indexes
--    and no constraint churn occurs.

-- Serves default Posts list ordering (created_at DESC, id DESC), cursor
-- pagination, created_from/created_before filters, and workspace count.
CREATE INDEX publications_workspace_created_idx
    ON publications (workspace_id, created_at DESC, id DESC);

-- Serves Today's undated drafts query (status IN ('draft', 'ready') AND
-- scheduled_at IS NULL ORDER BY updated_at DESC, id DESC LIMIT 12).
CREATE INDEX publications_workspace_undated_drafts_idx
    ON publications (workspace_id, updated_at DESC, id DESC)
    WHERE status IN ('draft', 'ready') AND scheduled_at IS NULL;

-- Serves Today's repeats population query (status = 'published' AND
-- actual_run_at range ORDER BY actual_run_at DESC LIMIT 120) as an index-only
-- scan covering id.
CREATE INDEX publications_workspace_published_run_idx
    ON publications (workspace_id, actual_run_at DESC, id)
    WHERE status = 'published' AND actual_run_at IS NOT NULL;

-- Non-unique duplicate of draft_revision_changes_pkey
-- (aggregate_type, aggregate_id, revision).
DROP INDEX IF EXISTS draft_revision_changes_aggregate_idx;

-- Drop exact duplicate unique indexes while preserving the canonical survivor
-- for each column tuple:
--   publications(id, workspace_id):
--     keep publications_id_workspace_unique;
--     drop publications_media_delivery_owner_idx, publications_provider_write_owner_idx
--   renditions(id, publication_id, social_account_id, platform):
--     keep renditions_media_delivery_owner_idx;
--     drop renditions_provider_write_owner_idx
--   social_accounts(id, workspace_id, platform):
--     keep social_accounts_media_delivery_owner_idx;
--     drop social_accounts_provider_write_owner_idx
DO $$
DECLARE
    pair text[];
    dup_idx text;
    survivor_idx text;
    fk record;
    rebound jsonb := '[]'::jsonb;
    item jsonb;
BEGIN
    FOREACH pair SLICE 1 IN ARRAY ARRAY[
        ARRAY['publications_media_delivery_owner_idx', 'publications_id_workspace_unique'],
        ARRAY['publications_provider_write_owner_idx', 'publications_id_workspace_unique'],
        ARRAY['renditions_provider_write_owner_idx', 'renditions_media_delivery_owner_idx'],
        ARRAY['social_accounts_provider_write_owner_idx', 'social_accounts_media_delivery_owner_idx']
    ]
    LOOP
        dup_idx := pair[1];
        survivor_idx := pair[2];

        IF to_regclass('public.' || dup_idx) IS NULL THEN
            CONTINUE;
        END IF;
        IF to_regclass('public.' || survivor_idx) IS NULL THEN
            RAISE EXCEPTION 'surviving unique index % does not exist; refusing to drop %', survivor_idx, dup_idx;
        END IF;

        FOR fk IN
            SELECT
                c.conrelid::regclass::text AS child_table,
                c.conname AS constraint_name,
                pg_get_constraintdef(c.oid) AS constraint_def,
                c.convalidated AS validated
            FROM pg_constraint c
            WHERE c.connamespace = 'public'::regnamespace
              AND c.contype = 'f'
              AND c.conindid = ('public.' || dup_idx)::regclass
        LOOP
            rebound := rebound || jsonb_build_array(jsonb_build_object(
                'child_table', fk.child_table,
                'constraint_name', fk.constraint_name,
                'constraint_def', fk.constraint_def,
                'validated', fk.validated
            ));
            EXECUTE format(
                'ALTER TABLE %s DROP CONSTRAINT %I',
                fk.child_table,
                fk.constraint_name
            );
        END LOOP;

        EXECUTE format('DROP INDEX public.%I', dup_idx);
    END LOOP;

    FOR item IN SELECT * FROM jsonb_array_elements(rebound)
    LOOP
        IF (item->>'validated')::boolean THEN
            EXECUTE format(
                'ALTER TABLE %s ADD CONSTRAINT %I %s NOT VALID',
                item->>'child_table',
                item->>'constraint_name',
                item->>'constraint_def'
            );
            EXECUTE format(
                'ALTER TABLE %s VALIDATE CONSTRAINT %I',
                item->>'child_table',
                item->>'constraint_name'
            );
        ELSE
            EXECUTE format(
                'ALTER TABLE %s ADD CONSTRAINT %I %s',
                item->>'child_table',
                item->>'constraint_name',
                item->>'constraint_def'
            );
        END IF;
    END LOOP;
END $$;
