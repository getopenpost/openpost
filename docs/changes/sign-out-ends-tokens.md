### Changed

- `openpost auth logout --revoke` ends the command line's token before removing it from the computer. It replaces `openpost auth token list` and `openpost auth token revoke`, because a token can no longer list or end other tokens. Manage those in **Settings → You → Developer access**.

### Security

- Signing out on a phone paired with a code ends that phone's access instead of only forgetting it.
