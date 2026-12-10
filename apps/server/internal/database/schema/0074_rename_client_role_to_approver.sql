-- The workspace role "client" is now "approver". Rights are unchanged. Rows,
-- CHECK constraints and the review-only workspace setting move to the new
-- name; the old name is no longer accepted.
ALTER TABLE workspace_members DROP CONSTRAINT workspace_members_role_check;
ALTER TABLE workspace_invitations DROP CONSTRAINT workspace_invitations_role_check;

UPDATE workspace_members SET role = 'approver' WHERE role = 'client';
UPDATE workspace_invitations SET role = 'approver' WHERE role = 'client';
UPDATE workspace_access_audit_events SET role = 'approver' WHERE role = 'client';
UPDATE workspace_access_audit_events SET previous_role = 'approver' WHERE previous_role = 'client';

ALTER TABLE workspace_members ADD CONSTRAINT workspace_members_role_check
	CHECK (role IN ('admin', 'editor', 'approver', 'viewer'));
ALTER TABLE workspace_invitations ADD CONSTRAINT workspace_invitations_role_check
	CHECK (role IN ('admin', 'editor', 'approver', 'viewer'));

ALTER TABLE workspaces RENAME COLUMN client_review_only TO approver_review_only;
