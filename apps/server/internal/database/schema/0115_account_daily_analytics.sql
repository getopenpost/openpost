-- Per-account daily provider analytics reports (for example YouTube Analytics
-- dimensions=day rows). Rows remain strictly per-account and per-day and
-- expire under provider cache retention policies via captured_at.

CREATE TABLE analytics_account_daily_reports (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    social_account_id TEXT NOT NULL REFERENCES social_accounts(id) ON DELETE CASCADE,
    platform TEXT NOT NULL,
    report_date DATE NOT NULL,
    metrics_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    metric_metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    captured_at TIMESTAMPTZ NOT NULL,
    UNIQUE (social_account_id, report_date)
);

CREATE INDEX analytics_account_daily_reports_workspace_account_date_idx
    ON analytics_account_daily_reports (workspace_id, social_account_id, report_date);

CREATE INDEX analytics_account_daily_reports_platform_captured_idx
    ON analytics_account_daily_reports (platform, captured_at);
