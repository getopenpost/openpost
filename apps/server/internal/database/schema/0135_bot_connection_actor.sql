-- Record the provider actor who initiated a bot ingress event and the verified
-- destination administrator who connected a Telegram chat, along with
-- disconnect fencing and pre-migration chat identity for Telegram connections.
--
-- The previous release names every column it reads from bot_ingress_events and
-- telegram_connections. bot_connection_nonces is left unchanged because the
-- previous release scans RETURNING * from it during a rolling deploy.
ALTER TABLE bot_ingress_events
    ADD COLUMN actor_reference text NOT NULL DEFAULT '' CHECK (length(actor_reference) <= 200),
    ADD COLUMN actor_kind text NOT NULL DEFAULT '' CHECK (length(actor_kind) <= 64);

ALTER TABLE telegram_connections
    ADD COLUMN connected_by_actor text NOT NULL DEFAULT '' CHECK (length(connected_by_actor) <= 200),
    ADD COLUMN connected_by_kind text NOT NULL DEFAULT '' CHECK (length(connected_by_kind) <= 64),
    ADD COLUMN disconnected_at timestamptz,
    ADD COLUMN previous_chat_id text NOT NULL DEFAULT '' CHECK (length(previous_chat_id) <= 64);
