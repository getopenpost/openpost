-- A profile is part of the destination binding. Disconnect can clear the
-- capability cache without releasing this workspace's reservation.
ALTER TABLE social_accounts ADD COLUMN backend_profile_id text NOT NULL DEFAULT '';

UPDATE social_accounts
SET backend_profile_id = capability_state_json->>'zernio_profile_id',
    capability_state_json = capability_state_json - 'zernio_profile_id'
WHERE publishing_backend = 'zernio' AND capability_state_json->>'zernio_profile_id' <> '';

-- Retirement before this migration erased account capabilities. Recover
-- only a saved, unambiguous login profile. Never infer one from a sibling.
UPDATE social_accounts AS a
SET backend_profile_id = c.profile_id
FROM publishing_connections AS c
WHERE a.publishing_connection_id = c.id AND c.workspace_id = a.workspace_id
  AND a.publishing_backend = 'zernio' AND c.profile_id <> ''
  AND a.platform = 'youtube' AND NOT a.is_active
  AND a.account_id LIKE 'retired-youtube:%' AND a.capability_state_json = '{}'
  AND a.backend_profile_id = ''
  AND NOT EXISTS (
      SELECT 1 FROM social_accounts AS other
      WHERE other.publishing_connection_id = c.id
        AND other.backend_profile_id <> '' AND other.backend_profile_id <> c.profile_id
  );

CREATE INDEX social_accounts_backend_profile_idx
    ON social_accounts (publishing_backend, backend_profile_id) WHERE backend_profile_id <> '';
