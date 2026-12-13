-- A branded hostname claimed by one Workspace. Several Workspaces may hold a
-- pending claim, but only one claim per hostname is ever active. The shared
-- Hosted hostname comes from configuration and has no row here.
CREATE TABLE tracked_link_domains (
    id text PRIMARY KEY,
    workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    hostname text NOT NULL CHECK (hostname <> '' AND hostname = lower(hostname)),
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('active', 'pending', 'disabled')),
    challenge text NOT NULL,
    is_default boolean NOT NULL DEFAULT false,
    created_by text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    verified_at timestamptz,
    UNIQUE (workspace_id, hostname)
);
CREATE UNIQUE INDEX tracked_link_domains_active_idx ON tracked_link_domains (hostname) WHERE status = 'active';
CREATE UNIQUE INDEX tracked_link_domains_default_idx ON tracked_link_domains (workspace_id) WHERE is_default;

-- Every address ever issued. It deliberately has no Workspace reference:
-- deleting a Workspace removes its links but never frees a distributed URL for
-- someone else.
CREATE TABLE tracked_link_addresses (
    domain text NOT NULL CHECK (domain = lower(domain)),
    slug text NOT NULL,
    PRIMARY KEY (domain, slug)
);

CREATE TABLE tracked_links (
    id text PRIMARY KEY,
    workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    domain text NOT NULL,
    slug text NOT NULL,
    destination text NOT NULL CHECK (destination <> ''),
    title text NOT NULL DEFAULT '',
    campaign text NOT NULL DEFAULT '',
    tags jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(tags) = 'array'),
    status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'archived')),
    expires_at timestamptz,
    next_destination text NOT NULL DEFAULT '',
    switch_at timestamptz,
    targets jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(targets) = 'array'),
    revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
    locked boolean NOT NULL DEFAULT false,
    created_by text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (domain, slug),
    UNIQUE (id, workspace_id),
    FOREIGN KEY (domain, slug) REFERENCES tracked_link_addresses (domain, slug),
    CHECK ((next_destination = '') = (switch_at IS NULL))
);
CREATE INDEX tracked_links_recent_idx ON tracked_links (workspace_id, created_at DESC, id);

-- Receipt that makes a create batch safe to retry.
CREATE TABLE tracked_link_requests (
    workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    request_id text NOT NULL,
    payload_hash text NOT NULL,
    link_ids jsonb NOT NULL CHECK (jsonb_typeof(link_ids) = 'array'),
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (workspace_id, request_id)
);
