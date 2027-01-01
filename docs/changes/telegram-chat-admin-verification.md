### Security

- Telegram bot connections now verify that the person posting `/connect` administers the destination chat, re-check administrator status before saving, record who connected the chat, ignore forwarded, edited, and linked-channel messages, and rate-limit repeated connection attempts per chat without consuming valid codes on non-admin attempts.
