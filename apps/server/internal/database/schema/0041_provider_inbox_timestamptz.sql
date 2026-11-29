-- Provider inbox receipts and transport leases stored their retry and lease
-- times as epoch milliseconds, so every query did clock arithmetic in Go. Store
-- them as timestamptz like every other time column. An unleased receipt had
-- lease_until = 0; it becomes NULL. next_attempt_at = 0 meant "due now" and
-- becomes the epoch, which is still due.
ALTER TABLE provider_inbox_receipts
	ALTER COLUMN next_attempt_at DROP DEFAULT,
	ALTER COLUMN lease_until DROP DEFAULT,
	ALTER COLUMN lease_until DROP NOT NULL,
	ALTER COLUMN next_attempt_at TYPE timestamptz USING to_timestamp(next_attempt_at / 1000.0),
	ALTER COLUMN lease_until TYPE timestamptz USING CASE WHEN lease_until > 0 THEN to_timestamp(lease_until / 1000.0) END,
	ALTER COLUMN next_attempt_at SET DEFAULT CURRENT_TIMESTAMP;

ALTER TABLE provider_inbox_transport_leases
	ALTER COLUMN expires_at TYPE timestamptz USING to_timestamp(expires_at / 1000.0);
