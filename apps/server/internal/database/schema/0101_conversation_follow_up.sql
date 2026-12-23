-- People can set a conversation aside to come back to it, as they can with a comment.
ALTER TABLE conversations ADD COLUMN follow_up_at timestamptz;
