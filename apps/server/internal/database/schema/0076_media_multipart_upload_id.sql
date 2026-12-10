-- A pending direct upload that sends its parts straight to object storage keeps
-- the storage multipart upload ID, so completion can finish it and cleanup can
-- abort it. The column is empty for every other upload.

ALTER TABLE media_attachments
    ADD COLUMN multipart_upload_id text NOT NULL DEFAULT '';
