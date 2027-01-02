-- Copying new posts: who copies what to where, which accounts are watched, what
-- was noticed and where each copy went. The previous release does not know
-- these tables and nothing it uses changes.

CREATE TABLE crosspost_rules (
    id text PRIMARY KEY,
    workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    origin_account_id text NOT NULL REFERENCES social_accounts(id) ON DELETE CASCADE,
    enabled boolean NOT NULL DEFAULT false,
    ask_first boolean NOT NULL DEFAULT false,
    delay_minutes integer NOT NULL DEFAULT 0 CHECK (delay_minutes IN (0, 10, 60)),
    only_tag text NOT NULL DEFAULT '',
    skip_phrase text NOT NULL DEFAULT '',
    enabled_at timestamp with time zone,
    -- The person whose access every copy needs, recorded when they turn it on.
    authority jsonb,
    revision integer NOT NULL DEFAULT 1,
    created_at timestamp with time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp with time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK (NOT enabled OR (enabled_at IS NOT NULL AND authority IS NOT NULL))
);
CREATE INDEX crosspost_rules_workspace_idx ON crosspost_rules (workspace_id, created_at);
CREATE INDEX crosspost_rules_origin_idx ON crosspost_rules (origin_account_id);

CREATE TABLE crosspost_rule_destinations (
    rule_id text NOT NULL REFERENCES crosspost_rules(id) ON DELETE CASCADE,
    social_account_id text NOT NULL REFERENCES social_accounts(id) ON DELETE CASCADE,
    position integer NOT NULL DEFAULT 0,
    PRIMARY KEY (rule_id, social_account_id)
);
CREATE INDEX crosspost_rule_destinations_account_idx ON crosspost_rule_destinations (social_account_id);

-- One row per watched account, shared by its rules. It exists while a rule of
-- the account is on. next_check_at alone decides when the account is read.
CREATE TABLE crosspost_sources (
    social_account_id text PRIMARY KEY REFERENCES social_accounts(id) ON DELETE CASCADE,
    workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    -- Where the network's list continues. Empty starts at since.
    position text NOT NULL DEFAULT '',
    since timestamp with time zone NOT NULL,
    next_check_at timestamp with time zone NOT NULL,
    -- Nobody may ask the network again before this, not even "Check now".
    not_before timestamp with time zone,
    last_checked_at timestamp with time zone,
    last_post_at timestamp with time zone,
    state text NOT NULL DEFAULT 'watching' CHECK (state IN ('watching', 'paused', 'reconnect')),
    state_message text NOT NULL DEFAULT '',
    failures integer NOT NULL DEFAULT 0,
    -- The connection that was refused. Reading starts again when it changes.
    refused_connection text NOT NULL DEFAULT '',
    created_at timestamp with time zone NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX crosspost_sources_due_idx ON crosspost_sources (next_check_at);
CREATE INDEX crosspost_sources_workspace_idx ON crosspost_sources (workspace_id);

CREATE TABLE crosspost_items (
    id text PRIMARY KEY,
    workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    rule_id text NOT NULL REFERENCES crosspost_rules(id) ON DELETE CASCADE,
    origin_account_id text NOT NULL REFERENCES social_accounts(id) ON DELETE CASCADE,
    original_id text NOT NULL,
    excerpt text NOT NULL DEFAULT '',
    -- Recognizes the same words on another account. Empty without any words.
    text_hash text NOT NULL DEFAULT '',
    source_url text NOT NULL DEFAULT '',
    posted_at timestamp with time zone NOT NULL,
    last_part_at timestamp with time zone NOT NULL,
    parts integer NOT NULL DEFAULT 1,
    -- checking: it may be a post OpenPost published whose receipt is not in yet,
    -- so nobody sees the row. copying: its drafts exist and are on their way.
    -- done: the destinations say what happened.
    state text NOT NULL CHECK (state IN ('checking', 'waiting', 'copying', 'done', 'skipped')),
    reason text NOT NULL DEFAULT '',
    -- The version of the rule its drafts were made with. Another one leaves
    -- what has not gone out to a person.
    rule_revision integer NOT NULL DEFAULT 0,
    due_at timestamp with time zone NOT NULL,
    leased_until timestamp with time zone,
    attempts integer NOT NULL DEFAULT 0,
    created_at timestamp with time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (rule_id, original_id)
);
CREATE INDEX crosspost_items_due_idx ON crosspost_items (due_at) WHERE state IN ('checking', 'waiting', 'copying');
CREATE INDEX crosspost_items_list_idx ON crosspost_items (workspace_id, posted_at DESC, id DESC);
CREATE INDEX crosspost_items_origin_idx ON crosspost_items (origin_account_id, original_id);
CREATE INDEX crosspost_items_created_idx ON crosspost_items (created_at);

-- Why one account did not get a post, or why its copy waits for a decision.
CREATE TABLE crosspost_item_destinations (
    item_id text NOT NULL REFERENCES crosspost_items(id) ON DELETE CASCADE,
    social_account_id text NOT NULL REFERENCES social_accounts(id) ON DELETE CASCADE,
    position integer NOT NULL DEFAULT 0,
    reason text NOT NULL DEFAULT '',
    -- The account already has this post, so nothing is missing there.
    has_post boolean NOT NULL DEFAULT false,
    PRIMARY KEY (item_id, social_account_id)
);
CREATE INDEX crosspost_item_destinations_account_idx ON crosspost_item_destinations (social_account_id);

-- The primary key is the promise of at most one copy per original and account.
-- A row is written in the transaction that creates the post and outlives the
-- item, the rule and the post. An account can be connected more than once, here
-- and in other workspaces, so the identities name the accounts on their network.
CREATE TABLE crosspost_copies (
    origin_account_id text NOT NULL REFERENCES social_accounts(id) ON DELETE CASCADE,
    original_id text NOT NULL,
    destination_account_id text NOT NULL REFERENCES social_accounts(id) ON DELETE CASCADE,
    workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    origin_identity text NOT NULL,
    destination_identity text NOT NULL,
    item_id text REFERENCES crosspost_items(id) ON DELETE SET NULL,
    publication_id text REFERENCES publications(id) ON DELETE SET NULL,
    -- The post as OpenPost wrote it. A later revision belongs to its editor.
    publication_revision integer NOT NULL DEFAULT 0,
    -- OpenPost publishes this post itself. Otherwise a person decides.
    automatic boolean NOT NULL DEFAULT false,
    created_at timestamp with time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (origin_account_id, original_id, destination_account_id)
);
CREATE UNIQUE INDEX crosspost_copies_automatic_idx ON crosspost_copies (origin_identity, original_id, destination_identity) WHERE automatic;
CREATE INDEX crosspost_copies_destination_idx ON crosspost_copies (destination_account_id);
CREATE INDEX crosspost_copies_workspace_idx ON crosspost_copies (workspace_id);
CREATE INDEX crosspost_copies_item_idx ON crosspost_copies (item_id);
CREATE INDEX crosspost_copies_publication_idx ON crosspost_copies (publication_id);
