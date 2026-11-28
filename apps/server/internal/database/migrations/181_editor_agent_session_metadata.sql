-- Editor tabs report what they have open so agents can pick the right session,
-- and tab_id lets one tab keep its session while it moves between projects.
ALTER TABLE editor_agent_sessions ADD COLUMN project_name TEXT NOT NULL DEFAULT '';
ALTER TABLE editor_agent_sessions ADD COLUMN storage TEXT NOT NULL DEFAULT '';
ALTER TABLE editor_agent_sessions ADD COLUMN revision TEXT NOT NULL DEFAULT '';
ALTER TABLE editor_agent_sessions ADD COLUMN tab_id TEXT NOT NULL DEFAULT '';
ALTER TABLE editor_agent_sessions ADD COLUMN last_activity_at TIMESTAMP;

CREATE INDEX editor_agent_sessions_tab
    ON editor_agent_sessions(workspace_id, user_id, tab_id);
