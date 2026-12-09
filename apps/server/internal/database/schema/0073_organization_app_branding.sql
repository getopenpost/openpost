-- App branding becomes one organization profile: a name and a square logo
-- that either replace OpenPost in the app or stay off. Workspace overrides,
-- dark logos and wordmarks are retired; workspaces keep their own avatars.

ALTER TABLE app_branding_profiles
    ADD COLUMN enabled boolean NOT NULL DEFAULT false;

-- An organization profile that was set (not reset to OpenPost) stays visible.
UPDATE app_branding_profiles
SET enabled = true
WHERE workspace_id IS NULL AND jsonb_typeof(profile_json) = 'object';

-- Queue deletion of the artwork the simpler model no longer keeps, in the
-- same shape and batch size as jobregistry.EnqueueStorageDeletes.
WITH retired AS (
    SELECT 'app-branding/' || organization_id || '/' || (profile_json -> slot ->> 'id') || '.png' AS key
    FROM app_branding_profiles
    CROSS JOIN unnest(ARRAY['logo', 'dark_logo', 'wordmark', 'dark_wordmark']) AS slot
    WHERE jsonb_typeof(profile_json) = 'object'
      AND profile_json -> slot ->> 'id' IS NOT NULL
      AND (workspace_id IS NOT NULL OR slot <> 'logo')
), batched AS (
    SELECT key, (row_number() OVER (ORDER BY key) - 1) / 10000 AS batch
    FROM retired
)
INSERT INTO jobs (id, type, payload, status, run_at, max_attempts, created_at)
SELECT gen_random_uuid()::text, 'storage_delete', jsonb_build_object('keys', jsonb_agg(key ORDER BY key)),
       'pending', now(), 10, now()
FROM batched
GROUP BY batch;

DELETE FROM app_branding_profiles WHERE workspace_id IS NOT NULL;

UPDATE app_branding_profiles
SET profile_json = CASE
    WHEN jsonb_typeof(profile_json) = 'object'
        THEN profile_json - 'dark_logo' - 'wordmark' - 'dark_wordmark'
    ELSE '{}'::jsonb
END;

ALTER TABLE app_branding_profiles
    DROP COLUMN workspace_id,
    DROP COLUMN allow_workspace_override;

CREATE UNIQUE INDEX app_branding_profiles_organization_idx ON app_branding_profiles (organization_id);
DROP INDEX app_branding_profiles_org_idx;
