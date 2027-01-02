-- Spending belongs to the payer. Removing a workspace never refunds a call.
CREATE TABLE ai_allowance_periods (
    organization_id text NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    period text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    held bigint NOT NULL DEFAULT 0 CHECK (held >= 0),
    spent bigint NOT NULL DEFAULT 0 CHECK (spent >= 0),
    notified smallint NOT NULL DEFAULT 0,
    PRIMARY KEY (organization_id, period)
);
CREATE INDEX ai_allowance_retention ON ai_allowance_periods (created_at);

-- A compact receipt survives loss of a worker or its response. No prompt,
-- provider output, or personal identifiers are needed to settle a hold.
CREATE TABLE ai_allowance_calls (
    receipt text PRIMARY KEY,
    organization_id text NOT NULL,
    period text NOT NULL,
    feature text NOT NULL,
    amount bigint NOT NULL CHECK (amount >= 0),
    held boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (organization_id, period) REFERENCES ai_allowance_periods ON DELETE CASCADE
);
CREATE INDEX ai_allowance_breakdown ON ai_allowance_calls (organization_id, period, feature);
CREATE INDEX ai_allowance_unsettled ON ai_allowance_calls (created_at) WHERE held;

-- Distinguish source admissions from manual runs of the very same definition.
CREATE TABLE workflow_ai_runs (
    run_id text PRIMARY KEY REFERENCES workflow_runs(id) ON DELETE CASCADE,
    automatic boolean NOT NULL,
    paused_seconds bigint NOT NULL DEFAULT 0
);

-- Runs a source started before this table existed may still be waiting. The
-- source records its event moments before it starts the run.
INSERT INTO workflow_ai_runs (run_id, automatic)
SELECT run.id, true FROM workflow_runs run
WHERE run.state NOT IN ('succeeded', 'failed', 'cancelled')
  AND EXISTS (
    SELECT 1 FROM workflow_events event
    WHERE event.workflow_id = run.workflow_id
      AND event.created_at BETWEEN run.created_at - interval '10 seconds' AND run.created_at
  );
