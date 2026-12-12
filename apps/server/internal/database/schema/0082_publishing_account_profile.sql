-- A profile is part of the destination binding. Disconnect can clear the
-- capability cache without releasing this workspace's reservation.
ALTER TABLE social_accounts ADD COLUMN backend_profile_id text NOT NULL DEFAULT '';

UPDATE social_accounts
SET backend_profile_id = capability_state_json->>'zernio_profile_id',
    capability_state_json = capability_state_json - 'zernio_profile_id'
WHERE publishing_backend = 'zernio' AND capability_state_json->>'zernio_profile_id' <> '';

CREATE INDEX social_accounts_backend_profile_idx
    ON social_accounts (publishing_backend, backend_profile_id) WHERE backend_profile_id <> '';
