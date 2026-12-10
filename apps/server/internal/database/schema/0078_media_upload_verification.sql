-- A large direct upload can be verified by a background job instead of inside
-- the completion request, which a proxy would time out. The job records what it
-- read from storage, or why the stored object is invalid, and a later
-- completion call finishes the upload from these values.

ALTER TABLE media_attachments
    ADD COLUMN upload_verified_size bigint NOT NULL DEFAULT 0,
    ADD COLUMN upload_verified_hash text NOT NULL DEFAULT '',
    ADD COLUMN upload_verified_prefix bytea,
    ADD COLUMN upload_verification_error text NOT NULL DEFAULT '';
