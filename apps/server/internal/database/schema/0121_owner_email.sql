-- A retry of the same reviewed selection never creates a second set of jobs.
CREATE TABLE owner_email_batches (
    id uuid PRIMARY KEY,
    actor_id text NOT NULL,
    request_hash text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE owner_email_optouts (
    user_id text PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE owner_emails (
    id text PRIMARY KEY,
    batch_id uuid REFERENCES owner_email_batches(id),
    actor_id text NOT NULL,
    user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    recipient text NOT NULL,
    subject text NOT NULL,
    message text NOT NULL,
    unsubscribe_token text NOT NULL UNIQUE,
    status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','accepted','skipped','failed')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (batch_id, user_id)
);
CREATE INDEX owner_emails_recent ON owner_emails(updated_at DESC);
CREATE INDEX owner_emails_recipient ON owner_emails(user_id,created_at DESC);
