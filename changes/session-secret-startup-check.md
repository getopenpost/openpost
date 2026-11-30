### Security

- Self-hosting: OpenPost refuses to start when `OPENPOST_JWT_SECRET` is unset, shorter than 32 characters, or a published example value such as a template placeholder. Before, only `check-config` checked it, so an instance started without a real secret signed sessions with a value anyone could use to sign in as any user. Generate one with `openssl rand -base64 32`, set it, and restart; everyone signs in again once. A weak `OPENPOST_ENCRYPTION_KEY` is reported in the log; OpenPost v8 replaces it and re-encrypts stored tokens on upgrade.
