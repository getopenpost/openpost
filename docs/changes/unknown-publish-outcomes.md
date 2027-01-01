### Fixed

- Instagram posts that went live behind a rate-limit answer are no longer marked as failed, so sending them again cannot create a duplicate. OpenPost now checks Instagram before deciding. (#523)
- The same rule now covers every network. A post is marked as failed only when the network clearly refused it. If the answer was lost or unclear, OpenPost looks for the post, and asks you to check when the network offers no lookup.
- A live post stays published when only its thumbnail, captions, translations, playlist or reply limit was refused. The post now says which part is missing.
- Threads finds a post whose answer was lost instead of publishing it again.
- A thread stops when a network does not say which post the next one should reply to.
- First comments, replies and direct messages that a network did not confirm say so instead of "failed". OpenPost never sends them again on its own.
- A first comment is no longer lost without a trace when OpenPost restarts right after publishing.
- Posts that may already be live now link to the network instead of your account settings.

### Changed

- After upgrading, OpenPost looks up failed Instagram posts from the last 28 days once and marks those that are live as published. Older ones need a check on Instagram.
