### Security

- Choosing an account after signing in to a network now deletes the temporary sign-in as soon as the account is saved. Sign-ins nobody finished are deleted within about an hour. Earlier versions kept both, encrypted, in the database.
- OpenPost now deletes other credentials when their access ends: X messaging access of disconnected accounts, signing secrets of revoked webhooks and publishing service keys that were rejected.
- Upgrading clears what earlier versions left behind. Backups made before the upgrade still contain it, encrypted.
- Instance backups no longer include unfinished sign-ins, one-time codes or other short-lived credentials.
