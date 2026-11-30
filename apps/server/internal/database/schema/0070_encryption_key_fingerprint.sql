-- One row recording a hash of the encryption key that protects this
-- database's encrypted columns. Start-up compares it with the configured key
-- so a self-hosted instance never generates a fresh key, or uses a stale
-- generated one, over data it could no longer decrypt. The key itself is
-- never stored.
CREATE TABLE instance_encryption_key (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    fingerprint text NOT NULL,
    recorded_at timestamptz NOT NULL DEFAULT now()
);
