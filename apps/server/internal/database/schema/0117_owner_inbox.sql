-- An explicit status applies only to the message the operator actually saw.
-- Reminders are independent of replies, including before the first message.
ALTER TABLE founder_conversations
    ADD COLUMN priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('urgent','high','normal','low')),
    ADD COLUMN follow_up_at timestamptz,
    ADD COLUMN owner_status text CHECK (owner_status IN ('needs_reply','waiting','resolved')),
    ADD COLUMN owner_status_message bigint,
    ADD COLUMN updated_by text REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE founder_messages ADD COLUMN operator_id text REFERENCES users(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX founder_outbound_request ON founder_messages(request_id) WHERE from_founder AND request_id IS NOT NULL;
CREATE INDEX founder_messages_timeline ON founder_messages(user_id,created_at DESC,id DESC);

-- Deliberately outside founder_messages, its delivery jobs and customer history.
CREATE TABLE owner_inbox_notes (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id text NOT NULL REFERENCES founder_conversations(user_id) ON DELETE CASCADE,
    operator_id text REFERENCES users(id) ON DELETE SET NULL,
    request_id uuid NOT NULL UNIQUE,
    body text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX owner_inbox_notes_history ON owner_inbox_notes(user_id,id DESC);

-- Discord replies may be imported long after they were written. Use the
-- original time so a delayed sync cannot bury a newer customer question.
CREATE VIEW owner_inbox AS
SELECT c.user_id,
       CASE WHEN m.id IS NULL THEN 'none'
            WHEN c.owner_status_message=m.id THEN c.owner_status
            WHEN m.from_founder THEN 'waiting' ELSE 'needs_reply' END AS status,
       c.priority,c.follow_up_at,m.created_at AS last_message_at,
       coalesce(m.body,'') AS last_message, m.id AS last_message_id,
       CASE WHEN NOT m.from_founder THEN (
           SELECT min(q.created_at) FROM founder_messages q
           WHERE q.user_id=c.user_id AND NOT q.from_founder
             AND (q.created_at,q.id) > (coalesce(reply.created_at,'-infinity'),coalesce(reply.id,0))
       ) ELSE m.created_at END AS needs_reply_since
FROM founder_conversations c
LEFT JOIN LATERAL (
    SELECT id,body,created_at,from_founder FROM founder_messages
    WHERE user_id=c.user_id ORDER BY created_at DESC,id DESC LIMIT 1
) m ON true
LEFT JOIN LATERAL (
    SELECT id,created_at FROM founder_messages
    WHERE user_id=c.user_id AND from_founder ORDER BY created_at DESC,id DESC LIMIT 1
) reply ON true;
