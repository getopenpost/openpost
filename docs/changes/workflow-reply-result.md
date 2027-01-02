### Fixed

- A workflow's **Reply to post** step now waits for the network. If the reply does not go out, the run fails, shows why and can tell you. Before, it counted as done as soon as the reply was queued.
- Where an account can't reply, such as on TikTok, the step is skipped with the reason. OpenPost says so when you turn on a workflow whose accounts can't reply at all.
- Cancelling a run takes back its reply if it has not gone out yet.
- If the network's answer to a reply was lost, the run asks you to check the post before you send it again.
- A workflow's reply from a Discord bot is now a real reply to your post. Before, it was a separate message.
- A short database outage no longer fails a running workflow. The step runs again.
- The API, command line and AI clients are told at once when an account can't reply. The error code is `reply_unavailable`.
