### Added

- Self-hosted instances generate `OPENPOST_JWT_SECRET` and `OPENPOST_ENCRYPTION_KEY` on first start when they are unset or empty, store them in `/data/secrets/instance.json` (mode 0600), and reuse them on later starts. Values set in the environment always win and never overwrite the file. Instance backup ZIPs do not include the file.
- OpenPost records a fingerprint of the encryption key in the database. A self-hosted instance refuses to start instead of generating a new key over existing encrypted data or a pending v7 import, and refuses a generated key that does not match the recorded one.
- Invitees can register with their invitation link while public registration is closed. The register request accepts an optional `invitation_token`.

### Changed

- Public registration on self-hosted instances now closes once the first account exists unless `OPENPOST_DISABLE_REGISTRATIONS=false` is set. An empty value counts as unset. Accounts that a configured single sign-on provider creates at first sign-in stay allowed unless the variable is explicitly `true`. Hosted is unchanged.
- The sign-up page of a fresh instance offers registration to the first administrator even when registration is closed afterwards.
- `OPENPOST_PUBLIC_URL` defaults to `OPENPOST_APP_URL` without a trailing slash, and `OPENPOST_MEDIA_URL` defaults to `/media` under it.

### Fixed

- The server checks its bootstrap secrets at start-up again. Since v5.2.0 only `check-config` validated them, so a self-hosted server could start with an empty JWT secret or encryption key. Hosted now refuses to start without either secret.
