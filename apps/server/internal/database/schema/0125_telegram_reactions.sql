-- Telegram sends absolute anonymous reaction counts per message. A post may
-- span multiple messages and update jobs can finish out of delivery order.
CREATE TABLE analytics_telegram_reactions (
    social_account_id text NOT NULL REFERENCES social_accounts(id) ON DELETE CASCADE,
    message_id text NOT NULL,
    reactions bigint NOT NULL CHECK (reactions >= 0),
    occurred_at timestamptz NOT NULL,
    update_id bigint NOT NULL,
    PRIMARY KEY (social_account_id, message_id)
);
CREATE INDEX telegram_receipts_message ON telegram_publish_receipts (message_id, rendition_id)
    WHERE status = 'accepted';
