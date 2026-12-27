-- Test accounts are a reporting dimension only. Never change authentication,
-- entitlements, delivery, or the Paddle record when an operator labels a user.
CREATE TABLE owner_test_accounts (
    user_id text PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE owner_access_grants (
    organization_id text PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
    plan_id text NOT NULL,
    snapshot text NOT NULL,
    expires_at timestamptz NOT NULL
);

CREATE TABLE owner_actions (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    actor_id text NOT NULL,
    target text NOT NULL,
    action text NOT NULL,
    reason text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

-- Ownership can transfer. An invited test member must never hide a paying team.
CREATE VIEW owner_organizations AS
SELECT o.id, o.name, member.user_id, coalesce(s.plan_id,'') AS plan,
       coalesce(s.provider,'') AS provider, coalesce(s.status,'none') AS status,
       coalesce(s.cancel_at_period_end,false) AS canceling, s.current_period_end AS period_end,
       s.updated_at AS changed_at, coalesce(s.provider_price_id,'') AS price_id,
       coalesce(g.plan_id,'') AS grant_plan, g.expires_at AS grant_until,
       t.user_id IS NOT NULL AS test
FROM organizations o
JOIN organization_members member ON member.organization_id = o.id AND member.role = 'owner'
LEFT JOIN owner_test_accounts t ON t.user_id = member.user_id
LEFT JOIN billing_subscriptions s ON s.organization_id = o.id
LEFT JOIN owner_access_grants g ON g.organization_id = o.id AND g.expires_at > now();

CREATE TABLE owner_ai_reviews (
    issue_id text PRIMARY KEY REFERENCES owner_issues(id) ON DELETE CASCADE,
    actor_id text NOT NULL, requested_at timestamptz NOT NULL DEFAULT now(),
    model text NOT NULL, priority text NOT NULL DEFAULT '', reason text NOT NULL DEFAULT '',
    tokens bigint, cost_usd double precision
);
