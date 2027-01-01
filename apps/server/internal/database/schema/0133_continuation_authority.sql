-- The preceding binary reads the entire ticket row on consumption. Keep
-- that shape stable through rollout and remove the snapshot with the ticket.
CREATE TABLE mcp_media_upload_authorities (
    ticket_id text PRIMARY KEY REFERENCES mcp_media_upload_tickets(id) ON DELETE CASCADE,
    authority jsonb NOT NULL
);

-- Old upload credentials lack the evidence needed to authorize a retry.
DELETE FROM mcp_media_upload_tickets WHERE consumed_at IS NULL;
DELETE FROM idempotency_records WHERE operation_id = 'create-local-media-upload-ticket';

-- The old relay leases with RETURNING *. Leave requests unchanged so both
-- versions can read them during the migration.
ALTER TABLE editor_agent_sessions ADD COLUMN authority jsonb;

CREATE TABLE editor_agent_request_authorities (
    request_id text PRIMARY KEY REFERENCES editor_agent_requests(id) ON DELETE CASCADE,
    authority jsonb NOT NULL,
    required_level text NOT NULL
);
