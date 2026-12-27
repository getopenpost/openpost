-- Conversations belong to people, independent of workspace membership.
CREATE TABLE founder_conversations (
    user_id text PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    id bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
    channel_id text NOT NULL,
    founder_id text NOT NULL,
    thread_id text UNIQUE,
    thread_ready boolean NOT NULL DEFAULT false,
    discord_cursor text NOT NULL DEFAULT '',
    last_reply bigint NOT NULL DEFAULT 0,
    read_through bigint NOT NULL DEFAULT 0,
    last_activity timestamptz NOT NULL DEFAULT now(),
    next_sync_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX founder_conversations_due ON founder_conversations(next_sync_at) WHERE thread_ready;

CREATE TABLE founder_messages (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id text NOT NULL REFERENCES founder_conversations(user_id) ON DELETE CASCADE,
    from_founder boolean NOT NULL DEFAULT false,
    body text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    has_screenshot boolean NOT NULL DEFAULT false,
    has_diagnostics boolean NOT NULL DEFAULT false,
    request_id uuid,
    request_hash text,
    pending_report jsonb,
    job_id text,
    discord_id text UNIQUE,
    UNIQUE (user_id, request_id)
);
CREATE INDEX founder_messages_history ON founder_messages(user_id, id DESC);
CREATE INDEX founder_messages_pending ON founder_messages(created_at) WHERE pending_report IS NOT NULL;
