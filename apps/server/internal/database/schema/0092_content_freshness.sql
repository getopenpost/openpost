ALTER TABLE repost_policies ADD COLUMN check_freshness boolean NOT NULL DEFAULT false;

CREATE TABLE content_freshness_assessments (
    workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    rendition_id text NOT NULL REFERENCES renditions(id) ON DELETE CASCADE,
    content_fingerprint text NOT NULL,
    freshness text NOT NULL CHECK (freshness IN ('evergreen', 'time_sensitive', 'historical', 'uncertain')),
    freshness_probability double precision NOT NULL CHECK (freshness_probability BETWEEN 0 AND 1),
    contains_expiry_language boolean NOT NULL,
    contains_expiry_probability double precision NOT NULL CHECK (contains_expiry_probability BETWEEN 0 AND 1),
    event_dependent boolean NOT NULL,
    event_dependent_probability double precision NOT NULL CHECK (event_dependent_probability BETWEEN 0 AND 1),
    deterministic_past_date boolean NOT NULL,
    model text NOT NULL,
    rubric_version text NOT NULL,
    published_at timestamptz NOT NULL,
    evaluated_at timestamptz NOT NULL,
    workspace_timezone text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, rendition_id)
);
