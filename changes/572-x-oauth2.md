### Fixed

- X accounts can be connected again with X developer apps created on or after December 1, 2026, which cannot enable OAuth 1.0a. Set `X_OAUTH2_CLIENT_ID` and `X_OAUTH2_CLIENT_SECRET` (or `oauth2_client_id` and `oauth2_client_secret` on the X entry in `OPENPOST_PROVIDER_APPS`) and OpenPost connects X with OAuth 2.0 and PKCE.

### Added

- Instances that already use X OAuth 1.0a move each connected X account to OAuth 2.0 on its next use once OAuth 2.0 credentials of the same X app are set, with no reconnect. X retires OAuth 1.0a on January 31, 2027; without OAuth 2.0 credentials OpenPost keeps using OAuth 1.0a and logs a startup warning.
- X OAuth 2.0 accounts refresh their rotating tokens automatically, upload media through the X API v2 media endpoints, and revoke their token on disconnect.
