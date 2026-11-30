### Security

- Self-hosted instances replace a weak `OPENPOST_ENCRYPTION_KEY` on start-up. A key that is unset, shorter than 32 characters or a published example value (template placeholders such as `change-this-...` and `REPLACE-WITH-...`, and the values from a community Synology guide) protected nothing in v7. When every kind of stored secret decrypts with it, OpenPost generates a new key, stores it in `/data/secrets/instance.json`, re-encrypts all stored secrets in one transaction and records the new key. Otherwise it refuses to start and changes nothing. Before a v7 SQLite import, OpenPost checks that the key it will use decrypts the secrets in the SQLite file; without such a key it refuses before importing and leaves the SQLite file in place.
- Self-hosted instances replace a weak `OPENPOST_JWT_SECRET` the same way and sign out every session once. v7 instances started without the secret signed sessions with an empty key, so anyone could forge one.
- After a replacement the generated value wins over the weak environment value, which is ignored with a warning on every start until it is removed.
- The sign-in service refuses to sign or accept tokens with an empty secret.
- Hosted refuses to start with a weak JWT secret or encryption key, not only a missing one. `OPENPOST_PROXY_AUTH_SECRET`, `OPENPOST_MEDIA_SIGNING_KEY` and `OPENPOST_ENCRYPTION_PREVIOUS_KEYS` reject published example values as well as short ones.

### Fixed

- `rotate-encryption-key` re-encrypts outgoing webhook signing secrets. They were left on the previous key.
