-- Persist the intent before contacting Paddle. A timeout is not a refusal.
CREATE TABLE owner_billing_operations (
    id text PRIMARY KEY,
    actor_user_id text NOT NULL,
    organization_id text NOT NULL,
    environment text NOT NULL,
    action text NOT NULL,
    target text NOT NULL,
    provider_id text NOT NULL,
    reason text NOT NULL,
    before_state jsonb NOT NULL,
    effect jsonb NOT NULL,
    status text NOT NULL CHECK (status IN ('pending', 'confirmed', 'failed')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX owner_billing_pending ON owner_billing_operations (environment, target)
    WHERE status = 'pending';
CREATE INDEX owner_billing_recent ON owner_billing_operations (created_at DESC);
