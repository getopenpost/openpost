### Security

- Connecting an account now saves only the identity the network confirmed for that sign-in. For Bluesky, the server must be the one named in the account's identity record. An account that moved to another server keeps its posts when you connect it again.
- Bluesky passwords and tokens stay with the account's own server. OpenPost no longer follows redirects from it, and it reads chats only from Bluesky's servers when Bluesky hosts the account.
- Reconnecting a Mastodon, Pixelfed, PeerTube, Lemmy or PieFed account finds the one you already have, however you type the server's address.
- Connecting dev/null now checks that the SSH key is on the GitHub account you entered.
