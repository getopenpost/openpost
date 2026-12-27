CREATE TABLE owner_issues (
    id text PRIMARY KEY DEFAULT gen_random_uuid()::text,
    source text NOT NULL CHECK (source IN ('github','posthog','diagnostic','feedback','manual','cloud')),
    dedupe_key text NOT NULL,
    title text NOT NULL,
    summary text NOT NULL DEFAULT '',
    external_url text NOT NULL DEFAULT '',
    category text NOT NULL DEFAULT '',
    version text NOT NULL DEFAULT '',
    user_id text REFERENCES users(id) ON DELETE SET NULL,
    priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('urgent','high','normal','low')),
    state text NOT NULL DEFAULT 'open' CHECK (state IN ('open','acknowledged','watching','resolved')),
    priority_override boolean NOT NULL DEFAULT false,
    state_override boolean NOT NULL DEFAULT false,
    occurrences bigint NOT NULL DEFAULT 1 CHECK (occurrences >= 0),
    impact bigint NOT NULL DEFAULT 0 CHECK (impact >= 0),
    first_seen timestamptz NOT NULL DEFAULT now(),
    last_seen timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (source, dedupe_key)
);
CREATE INDEX owner_issues_queue ON owner_issues (state, priority, last_seen DESC);
CREATE INDEX owner_issues_customer ON owner_issues (user_id) WHERE user_id IS NOT NULL;

CREATE TABLE owner_issue_notes (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    issue_id text NOT NULL REFERENCES owner_issues(id) ON DELETE CASCADE,
    operator_id text REFERENCES users(id) ON DELETE SET NULL,
    body text NOT NULL,
    priority text NOT NULL,
    state text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX owner_issue_notes_history ON owner_issue_notes (issue_id, id DESC);

-- Only an opaque installation digest and a counter per sender window survive.
CREATE TABLE owner_issue_samples (
    issue_id text NOT NULL REFERENCES owner_issues(id) ON DELETE CASCADE,
    installation text NOT NULL,
    version text NOT NULL,
    window_key text NOT NULL,
    occurrences integer NOT NULL,
    first_seen timestamptz NOT NULL,
    last_seen timestamptz NOT NULL,
    PRIMARY KEY (issue_id, installation, version, window_key)
);
CREATE INDEX owner_issue_samples_versions ON owner_issue_samples (issue_id, version);
