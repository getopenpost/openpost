### Security

- Telegram bot connections now verify that the person posting `/connect` administers the destination chat via the chat administrator list, re-check administrator status before saving, prevent queued commands from undoing a disconnect, keep scheduled posts publishing after group-to-supergroup migration, ignore forwarded, edited, and linked-channel messages, and rate-limit repeated connection attempts per sender without consuming valid codes on fixable refusals.
