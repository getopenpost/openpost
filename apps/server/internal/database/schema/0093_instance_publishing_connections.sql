-- Keep workspace-owned credentials and reservations when the operator
-- starts managing sign-in. Existing accounts stay on their original row.
ALTER TABLE publishing_connections
    ADD COLUMN instance_managed boolean NOT NULL DEFAULT false,
    DROP CONSTRAINT publishing_connections_workspace_id_backend_key,
    ADD UNIQUE (workspace_id, backend, instance_managed),
    ADD CHECK (NOT instance_managed OR (
        id LIKE 'instance:%' AND profile_id <> '' AND server_key_fingerprint <> ''
        AND credential_encrypted IS NULL
    ));
