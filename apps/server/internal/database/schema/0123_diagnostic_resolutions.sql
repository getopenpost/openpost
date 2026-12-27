-- Remember which releases were resolved even after a later regression reopens
-- the group. Old receivers continue writing windows during the rolling upgrade.
ALTER TABLE owner_issue_samples ADD COLUMN resolved boolean NOT NULL DEFAULT false;

UPDATE owner_issue_samples s SET resolved = true
FROM owner_issues i
WHERE i.id = s.issue_id AND i.source = 'diagnostic' AND i.state = 'resolved';
