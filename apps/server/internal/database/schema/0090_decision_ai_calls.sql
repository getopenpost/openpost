-- Shared accounting for structured AI decision evaluations across features
-- (workflows, post builder, composer preflight, inbox triage, freshness).
-- Attempts are claimed before remote dispatch and finalized even after
-- cancellation, malformed output, or provider failure so duplicate dispatches
-- are prevented and nullable usage/cost remain inspectable.
CREATE TABLE decision_ai_calls (
    id text PRIMARY KEY,
    organization_id text NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    user_id text REFERENCES users(id) ON DELETE SET NULL,
    feature text NOT NULL,
    operation text NOT NULL,
    attempt_key text NOT NULL,
    parent_receipt text NOT NULL DEFAULT '',
    requested_model text NOT NULL,
    model text NOT NULL DEFAULT '',
    provider text NOT NULL DEFAULT '',
    method text NOT NULL DEFAULT '' CHECK (method IN ('', 'native', 'structured_chat')),
    rubric_version text NOT NULL DEFAULT '',
    question_count integer NOT NULL CHECK (question_count > 0),
    provider_request_id text NOT NULL DEFAULT '',
    state text NOT NULL CHECK (state IN ('dispatched', 'completed', 'refused', 'invalid_output', 'failed', 'cancelled')),
    input_tokens bigint CHECK (input_tokens IS NULL OR input_tokens >= 0),
    output_tokens bigint CHECK (output_tokens IS NULL OR output_tokens >= 0),
    total_tokens bigint CHECK (total_tokens IS NULL OR total_tokens >= 0),
    cost_microusd bigint CHECK (cost_microusd IS NULL OR cost_microusd >= 0),
    latency_ms integer CHECK (latency_ms IS NULL OR latency_ms >= 0),
    created_at timestamp with time zone NOT NULL,
    finished_at timestamp with time zone,
    UNIQUE (workspace_id, feature, attempt_key)
);

CREATE INDEX decision_ai_calls_workspace_created_idx ON decision_ai_calls (workspace_id, created_at DESC, id);
CREATE INDEX decision_ai_calls_org_created_idx ON decision_ai_calls (organization_id, created_at DESC, id);
