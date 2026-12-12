ALTER TABLE provider_write_attempts ADD COLUMN media_failure jsonb;
ALTER TABLE provider_deliveries ADD COLUMN media_failure jsonb;
