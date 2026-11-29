-- Backstops for core status and role columns. Go still validates; these stop
-- a stray writer. Values come from jobregistry.Status* and the models
-- Publication/Rendition status and Workspace/Organization role constants.
-- NOT VALID then VALIDATE checks existing rows without blocking writes for the
-- whole scan.
ALTER TABLE jobs ADD CONSTRAINT jobs_status_check
	CHECK (status IN ('pending', 'processing', 'completed', 'failed')) NOT VALID;
ALTER TABLE publications ADD CONSTRAINT publications_status_check
	CHECK (status IN ('draft', 'ready', 'scheduled', 'publishing', 'published', 'failed')) NOT VALID;
ALTER TABLE renditions ADD CONSTRAINT renditions_status_check
	CHECK (status IN ('draft', 'ready', 'scheduled', 'publishing', 'published', 'failed')) NOT VALID;
ALTER TABLE rendition_segments ADD CONSTRAINT rendition_segments_status_check
	CHECK (status IN ('draft', 'ready', 'scheduled', 'publishing', 'published', 'failed')) NOT VALID;
ALTER TABLE workspace_members ADD CONSTRAINT workspace_members_role_check
	CHECK (role IN ('admin', 'editor', 'client', 'viewer')) NOT VALID;
ALTER TABLE workspace_members ADD CONSTRAINT workspace_members_status_check
	CHECK (status IN ('active', 'inactive')) NOT VALID;
ALTER TABLE organization_members ADD CONSTRAINT organization_members_role_check
	CHECK (role IN ('owner', 'admin', 'member')) NOT VALID;
ALTER TABLE workspace_invitations ADD CONSTRAINT workspace_invitations_role_check
	CHECK (role IN ('admin', 'editor', 'client', 'viewer')) NOT VALID;

ALTER TABLE jobs VALIDATE CONSTRAINT jobs_status_check;
ALTER TABLE publications VALIDATE CONSTRAINT publications_status_check;
ALTER TABLE renditions VALIDATE CONSTRAINT renditions_status_check;
ALTER TABLE rendition_segments VALIDATE CONSTRAINT rendition_segments_status_check;
ALTER TABLE workspace_members VALIDATE CONSTRAINT workspace_members_role_check;
ALTER TABLE workspace_members VALIDATE CONSTRAINT workspace_members_status_check;
ALTER TABLE organization_members VALIDATE CONSTRAINT organization_members_role_check;
ALTER TABLE workspace_invitations VALIDATE CONSTRAINT workspace_invitations_role_check;
