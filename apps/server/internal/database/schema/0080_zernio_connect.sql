-- One remote profile per OpenPost workspace. Existing encrypted keys stay
-- usable for delivery but grant no new network logins until configured.
ALTER TABLE publishing_connections
    ADD COLUMN profile_id text NOT NULL DEFAULT '',
    ADD COLUMN profile_name text NOT NULL DEFAULT '',
    ADD COLUMN enabled_platforms text[] NOT NULL DEFAULT '{}',
    ADD COLUMN generation bigint NOT NULL DEFAULT 0;

CREATE UNIQUE INDEX publishing_connections_profile_idx
    ON publishing_connections (backend, profile_id) WHERE profile_id <> '';
