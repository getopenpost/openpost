-- Keep the binding after disconnect so queued work cannot fall back to a
-- native provider or a different remote identity. Only the key is erased.
CREATE TABLE publishing_connections (
    id text PRIMARY KEY,
    workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    backend text NOT NULL,
    backend_user_id text NOT NULL,
    backend_workspace_id text NOT NULL,
    credential_encrypted bytea,
    server_key_fingerprint text NOT NULL DEFAULT '',
    CHECK (credential_encrypted IS NULL OR server_key_fingerprint = ''),
    revoked_at timestamptz,
    UNIQUE (workspace_id, backend),
    UNIQUE (id, workspace_id, backend)
);

ALTER TABLE social_accounts
    ADD COLUMN publishing_connection_id text,
    ADD COLUMN publishing_backend text NOT NULL DEFAULT '',
    ADD COLUMN backend_account_id text NOT NULL DEFAULT '',
    ADD FOREIGN KEY (publishing_connection_id, workspace_id, publishing_backend)
        REFERENCES publishing_connections (id, workspace_id, backend),
    ADD CONSTRAINT publishing_account_binding CHECK (
        (publishing_connection_id IS NULL AND publishing_backend = '' AND backend_account_id = '') OR
        (publishing_connection_id IS NOT NULL AND publishing_backend <> '' AND backend_account_id <> ''
            AND oauth_grant_id = '' AND octet_length(access_token_encrypted) = 0
            AND coalesce(octet_length(refresh_token_encrypted), 0) = 0)
    );

CREATE UNIQUE INDEX social_accounts_backend_identity_idx
    ON social_accounts (publishing_connection_id, backend_account_id)
    WHERE publishing_connection_id IS NOT NULL;
