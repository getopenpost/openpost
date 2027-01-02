# Environment Variables

This reference is for operators configuring an OpenPost instance.

This page summarizes the env vars used by the backend. Some values in `.env.example` are recommended deployment examples; code defaults may differ.

## File-backed values

Most variables loaded through the main backend config loader can also be loaded from `<VARIABLE>_FILE`. OpenPost checks the direct variable first, then its file variant, then any legacy aliases and their file variants. File contents are trimmed before use.

Adapter-only variables read directly by provider code, such as `META_GRAPH_API_VERSION`, do not currently support `_FILE` variants.

This is useful for Docker, Podman, Kubernetes, NixOS, and sops-managed secrets:

```sh
OPENPOST_JWT_SECRET_FILE=/run/secrets/openpost-jwt-secret
OPENPOST_ENCRYPTION_KEY_FILE=/run/secrets/openpost-encryption-key
OPENPOST_DATABASE_URL_FILE=/run/secrets/openpost-database-url
```

Leave the direct variable unset when you want the file value to win.

## Admin-managed optional settings

Instance administrators can manage account policy, Paddle billing, authentication, email, OpenPost Image Editor, stock media, feedback, provider behavior, and provider-app settings in **Settings → Instance → Configuration**. OpenPost encrypts every database-backed value with `OPENPOST_ENCRYPTION_KEY`; secret values are write-only and the API only reports whether one exists.

For these administrator-managed values, except provider apps, configuration precedence is:

1. an encrypted administrator override in the database;
2. a direct environment variable or its `_FILE` variant;
3. the documented application default.

When an environment value already exists, the screen names its variable and clearly labels both a pending override and an active override. The environment value stays configured as the fallback but is not returned separately by the API. Database changes are validated and saved together, then take effect after the next server restart. Removing an administrator override returns the setting to its environment value or default after restart.

Bootstrap and data-plane settings stay deployment-only because OpenPost needs them before it can read the database: edition, port, database URL, public application origins and CORS, `OPENPOST_JWT_SECRET`, `OPENPOST_ENCRYPTION_KEY`, and storage. Paddle billing values can come from either the deployment environment or the encrypted instance-admin registry; configure the complete required set before restarting a cloud instance. Provider apps keep their separate environment-first precedence, as described below. Adapter-only variables such as `META_GRAPH_API_VERSION` also remain deployment-only.

## Core settings

| Variable                                      |                                       Required | Default                                         | Description                                                                                                                                                                                                                        |
| --------------------------------------------- | ---------------------------------------------: | ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OPENPOST_PORT`                               |                                             No | `8080`                                          | HTTP server port.                                                                                                                                                                                                                  |
| `OPENPOST_EDITION`                            |                                             No | `selfhost`                                      | Product edition. Valid values: `selfhost`, `cloud`. Cloud mode enforces hosted storage requirements at startup.                                                                                                                    |
| `OPENPOST_DATABASE_PATH`                      |                                             No | `/data/db/openpost.db`                          | Location of a v7 SQLite file to import on first start. It is not a database setting in v8.                                                                                                                                         |
| `OPENPOST_DATABASE_URL`                       |           Required outside the container image | empty                                           | PostgreSQL 17 connection URL. When empty, the image runs its bundled PostgreSQL in `/data/postgres`.                                                                                                                               |
| `OPENPOST_APP_URL`                            |             No, but set it in real deployments | `http://localhost:8080`                         | Public frontend origin used for CORS and auth flow assumptions.                                                                                                                                                                    |
| `OPENPOST_PUBLIC_URL`                         |                                             No | falls back to `OPENPOST_APP_URL`                | Canonical browser origin used when configuring WebAuthn/passkeys. Set this to your real app URL in production.                                                                                                                     |
| `OPENPOST_EXTRA_CORS_ORIGINS`                 |                                             No | empty                                           | Extra comma-separated origins to allow. Allows `OPENPOST_APP_URL` plus these explicit origins. Wildcard `*` is rejected in every edition.                                                                                          |
| `OPENPOST_UPLOAD_URL`                         |                                             No | falls back to `OPENPOST_PUBLIC_URL`             | Origin that receives files uploaded through the MCP file picker. Point it at a hostname that bypasses a CDN with a request-body limit, such as a DNS-only record to the same server.                                               |
| `OPENPOST_LINK_SHARED_HOST`                   |                                             No | empty                                           | Dedicated hostname for generated short links, without scheme, port, or path. See [Tracked links](cors-and-urls.md#tracked-links).                                                                                                  |
| `OPENPOST_LINK_CNAME`                         |                                             No | empty                                           | DNS CNAME target for branded workspace link domains.                                                                                                                                                                               |
| `OPENPOST_LINK_COUNTRY_DB`                    |                                             No | empty                                           | Path to a local MaxMind-compatible country database for click-country reporting.                                                                                                                                                   |
| `OPENPOST_LINK_STOP_SHARED_ISSUANCE`          |                                             No | `false`                                         | Stops issuing new shared short links while keeping existing redirects working.                                                                                                                                                     |
| `OPENPOST_TRUSTED_PROXY_CIDRS`                | No, required behind an HTTPS-terminating proxy | empty                                           | Comma-separated immediate proxy network CIDRs. Empty ignores forwarded client IP and scheme headers. See [reverse proxy setup](../installation/reverse-proxy.md).                                                                  |
| `OPENPOST_ALLOWED_PRIVATE_CIDRS`              |                                             No | empty                                           | Comma-separated CIDRs of private networks that outbound requests may reach, such as a Mastodon on the same host or a VPN. Any URL a user enters can reach them, so never list ranges such as `169.254.0.0/16`. Self-hosted only.   |
| `OPENPOST_DISABLE_REGISTRATIONS`              |                                             No | `true` on self-hosted (`false` in cloud)        | Closes new self-service signups once the first account exists. Self-hosted instances close registration by default; set `false` explicitly to keep public signup open. Invitations keep working.                                   |
| `OPENPOST_OAUTH_DYNAMIC_REGISTRATION_ENABLED` |                                             No | `false`                                         | Advertises and enables unauthenticated OAuth dynamic client registration. Keep disabled for operator-reviewed applications.                                                                                                        |
| `OPENPOST_MCP_MODE`                           |                                             No | `direct`                                        | Tool list mode for `/mcp`: `direct`, `search`, or `both`. `/mcp/code` always uses compact search mode.                                                                                                                             |
| `OPENPOST_PUBLIC_PROFILES_ENABLED`            |                                             No | `true`                                          | Allows users to publish username-based profiles. Set `false` to disable the public API and return `404` from direct profile pages.                                                                                                 |
| `OPENPOST_LEGAL_ACCEPTANCE_REQUIRED`          |                         Required in cloud mode | `false` for self-host, `true` for cloud         | Requires explicit registration acceptance of the configured Terms and Privacy Policy versions.                                                                                                                                     |
| `OPENPOST_TERMS_URL`                          |                         Required in cloud mode | hosted URL in cloud, empty otherwise            | Public Terms of Service URL shown during registration.                                                                                                                                                                             |
| `OPENPOST_PRIVACY_URL`                        |                         Required in cloud mode | hosted URL in cloud, empty otherwise            | Public Privacy Policy URL shown during registration.                                                                                                                                                                               |
| `OPENPOST_TERMS_VERSION`                      |                         Required in cloud mode | `2026-08-05` in cloud, empty otherwise          | Version stored on the user record when the terms are accepted.                                                                                                                                                                     |
| `OPENPOST_PRIVACY_VERSION`                    |                         Required in cloud mode | `2026-09-01` in cloud, empty otherwise          | Version stored on the user record when the privacy policy is acknowledged.                                                                                                                                                         |
| `OPENPOST_SUPPORT_EMAIL`                      |                         Required in cloud mode | `rodrigo@openpo.st` in cloud, empty otherwise   | Support contact shown when password recovery is unavailable.                                                                                                                                                                       |
| `OPENPOST_EMAIL_VERIFICATION_REQUIRED`        |                         Required in cloud mode | `false` for self-host, `true` for cloud         | Requires a new email-and-password account to confirm a six-digit code before OpenPost creates a session. Existing users are marked verified during migration.                                                                      |
| `OPENPOST_EMAIL_PROVIDER`                     |                                             No | inferred when possible                          | Optional mail transport for authentication and user notifications: `smtp`, `resend`, or `cloudflare`. When verification is required but no transport is ready, password registration is unavailable until an admin configures one. |
| `OPENPOST_EMAIL_FROM`                         |           Required when a mail provider is set | falls back to `OPENPOST_SMTP_FROM`              | Verified sender used for signup codes, password resets, Transactional Workspace invitations, and user notifications.                                                                                                               |
| `OPENPOST_TELEMETRY_ENABLED`                  |                         Required in cloud mode | `false` for self-host, `true` for cloud         | Makes privacy-limited PostHog browser choices available and enables separate service and error telemetry after restart. Self-hosted operators must opt in explicitly.                                                              |
| `OPENPOST_POSTHOG_PROJECT_TOKEN`              |             Required when telemetry is enabled | empty                                           | Browser-safe write token for the operator-owned PostHog project. This is not a personal API key.                                                                                                                                   |
| `OPENPOST_POSTHOG_API_HOST`                   |             Required when telemetry is enabled | empty                                           | Direct PostHog ingestion endpoint used by the backend, such as `https://eu.i.posthog.com`.                                                                                                                                         |
| `OPENPOST_POSTHOG_BROWSER_HOST`               |                                             No | API host for self-hosting, Hosted service proxy | Browser ingestion endpoint or first-party reverse proxy. Cloud mode defaults to `https://cool.openpo.st`; an explicit value overrides that default.                                                                                |
| `OPENPOST_POSTHOG_UI_HOST`                    |                    Required with browser proxy | empty for self-host, EU UI for cloud            | Real PostHog application host, such as `https://eu.posthog.com`, used separately from an ingestion proxy.                                                                                                                          |
| `OPENPOST_TELEMETRY_ENVIRONMENT`              |                                             No | `selfhost` or `production` by edition           | Stable environment label attached to events. Use separate PostHog projects for production, staging, and development.                                                                                                               |
| `OPENPOST_RESEND_API_KEY`                     |              Required for the Resend transport | empty                                           | Resend API key. Supports `OPENPOST_RESEND_API_KEY_FILE`.                                                                                                                                                                           |
| `OPENPOST_CLOUDFLARE_EMAIL_ACCOUNT_ID`        |          Required for the Cloudflare transport | empty                                           | Cloudflare account ID for Email Service.                                                                                                                                                                                           |
| `OPENPOST_CLOUDFLARE_EMAIL_API_TOKEN`         |          Required for the Cloudflare transport | empty                                           | Cloudflare API token with Email Sending permission. Supports `OPENPOST_CLOUDFLARE_EMAIL_API_TOKEN_FILE`.                                                                                                                           |
| `OPENPOST_EMAIL_DELIVERY_WEBHOOK_SECRET`      |                                             No | empty                                           | HMAC secret for delivery callbacks at `POST /api/v1/email/delivery/webhook`. Supports `OPENPOST_EMAIL_DELIVERY_WEBHOOK_SECRET_FILE`. Leave empty when the email transport cannot send delivery callbacks.                          |

| `OPENPOST_SMTP_HOST` | Required for the SMTP transport | empty | SMTP host used for authentication, Transactional Workspace invitations, and user notification mail. |
| `OPENPOST_SMTP_PORT` | No | `587` | SMTP port. Use 587 with STARTTLS or 465 with implicit TLS. |
| `OPENPOST_SMTP_USERNAME` | No | empty | SMTP authentication username. |
| `OPENPOST_SMTP_PASSWORD` | Required when SMTP username is set | empty | SMTP authentication password. Supports `OPENPOST_SMTP_PASSWORD_FILE`. |
| `OPENPOST_SMTP_FROM` | No | empty | Legacy SMTP sender fallback for `OPENPOST_EMAIL_FROM`. |
| `OPENPOST_SMTP_TLS_MODE` | No | `starttls` | `starttls`, `tls`, or `none`. Plaintext mode is rejected for non-loopback hosts. |
| `OPENPOST_SMTP_SERVER_NAME` | No | SMTP hostname | Optional TLS server-name override. |
| `OPENPOST_JWT_SECRET` | Required in cloud; generated if unset on self-hosted | generated on self-hosted | Secret used to sign JWTs. Must be at least 32 characters. When unset on a self-hosted instance, OpenPost generates one into `/data/secrets/instance.json`. |
| `OPENPOST_ENCRYPTION_KEY` | Required in cloud; generated if unset on self-hosted | generated on self-hosted | Secret used to encrypt stored OAuth tokens and admin-managed settings. Must be at least 32 characters. When unset on a self-hosted instance, OpenPost generates one into `/data/secrets/instance.json`. |
| `OPENPOST_ENCRYPTION_KEY_ID` | No | empty | Stable, non-secret identifier for the active encryption key, required before key rotation. |
| `OPENPOST_ENCRYPTION_PREVIOUS_KEYS` | No | empty | JSON object mapping previous key IDs to previous keys during encryption key rotation. Requires `OPENPOST_ENCRYPTION_KEY_ID`. |
| `OPENPOST_MEDIA_SIGNING_KEY` | No | `OPENPOST_ENCRYPTION_KEY` | Signs short-lived media URLs. Pin to the prior encryption key before rotating keys so existing URLs stay valid. |
| `OPENPOST_PROXY_AUTH_SECRET` | No | empty | Enables trusted reverse-proxy sign-in on self-hosted deployments. Must be at least 32 characters. |
| `OPENPOST_PROXY_AUTH_WORKSPACE_NAME` | No | `My Workspace` | Default workspace name created for users arriving through trusted proxy sign-in. |
| `OPENPOST_AUTH_GOOGLE_CLIENT_ID` | No | empty | Google OAuth client ID. Enables first-party Google sign-in and account linking when paired with its secret. |
| `OPENPOST_AUTH_GOOGLE_CLIENT_SECRET` | Required when the Google client ID is configured | empty | Google OAuth client secret. Prefer `OPENPOST_AUTH_GOOGLE_CLIENT_SECRET_FILE` in production. |
| `OPENPOST_OIDC_ISSUER` | No | empty | Exact issuer for the optional instance-wide OIDC provider. Private network issuers are allowed because this is trusted operator configuration. |
| `OPENPOST_OIDC_CLIENT_ID` | Required when OIDC issuer is set | empty | Client ID for the instance-wide OIDC provider. |
| `OPENPOST_OIDC_CLIENT_SECRET` | No | empty | OIDC client secret. Prefer `OPENPOST_OIDC_CLIENT_SECRET_FILE` in production. |
| `OPENPOST_OIDC_NAME` | No | `Single sign-on` | Provider label shown on the login page. |
| `OPENPOST_OIDC_SCOPES` | No | `openid profile email` | Space- or comma-separated OIDC scopes. OpenPost always includes `openid`. |
| `OPENPOST_OIDC_JIT_ENABLED` | No | `false` | Creates a passwordless local user after a verified first login. Existing accounts with the same email are never linked automatically. |
| `OPENPOST_OIDC_BOOTSTRAP_ALLOWLIST` | No | empty | Comma-separated exact issuer-and-subject pairs or emails that may become instance admin during environment-provider JIT. |
| `OPENPOST_SSO_BREAK_GLASS_EMAILS` | No | empty | Existing instance admins that may bypass required workspace SSO. Each account must already have a local password and TOTP or passkey. |
| `OPENPOST_STORAGE_DRIVER` | Required as `s3` in cloud mode | `local` | Media storage driver. Valid values: `local`, `s3`. |
| `OPENPOST_MEDIA_PATH` | No | `./media` | Local directory for uploaded media. |
| `OPENPOST_RECENT_PAGES_PATH` | No | empty | Persistent directory where OpenPost keeps the page code of versions that ran in the last seven days, about 50 MB per version. Pages opened before an update then keep working. When empty, those pages reload once after an update. |
| `OPENPOST_MEDIA_URL` | No | `/media`, resolved against the public app URL | Public base URL for media files. Set an absolute URL only for a separate media origin or path. |
| `OPENPOST_S3_ENDPOINT` | Required for R2 or non-AWS S3-compatible storage | empty | S3-compatible API endpoint. Native AWS S3 can leave this empty. |
| `OPENPOST_S3_REGION` | Required for S3-compatible storage and cloud mode | empty | S3 region. R2 commonly uses `auto`. |
| `OPENPOST_S3_BUCKET` | Required for S3-compatible storage and cloud mode | empty | Bucket name for uploaded media. |
| `OPENPOST_S3_ACCESS_KEY_ID` | Required for S3-compatible storage and cloud mode | empty | S3 access key ID. |
| `OPENPOST_S3_SECRET_ACCESS_KEY` | Required for S3-compatible storage and cloud mode | empty | S3 secret access key. |
| `OPENPOST_S3_PUBLIC_BASE_URL` | Required in cloud mode | empty | Public media base URL for provider fetches and preview links. |
| `OPENPOST_S3_FORCE_PATH_STYLE` | No | `false` | Force path-style S3 addressing for compatible providers that require it. |
| `OPENPOST_IMAGE_EDITOR_ENABLED` | No | `true` | Enables OpenPost Image Editor routes and APIs. Set `false` for an operational rollback; Media upload and library features remain available and OpenPost Image Editor migrations still run. |
| `OPENPOST_IMAGE_EDITOR_MODEL_BASE_URL` | No | `/image-editor-models` | Base URL for the background-removal model, WASM, and runtime assets. Leave unset to use the files embedded with OpenPost. |
| `OPENPOST_STOCK_MEDIA_ENABLED` | No | `false` | Enables rate-limited stock search for providers that also have a configured server-side key. |
| `OPENPOST_ZERNIO_INSTANCE_API_KEY` | No | empty | Dedicated read and write key for [instance-wide sign-in](#zernio-publishing). Supports `OPENPOST_ZERNIO_INSTANCE_API_KEY_FILE`. |
| `OPENPOST_ZERNIO_INSTANCE_PLATFORMS` | No | empty | Comma-separated network IDs for new sign-ins in every workspace. Requires the instance key. |
| `OPENPOST_ZERNIO_WEBHOOK_SECRET` | No | empty | Standard Webhooks v2 signing secret for `POST /api/v1/provider-inbox/zernio` comment webhooks on instance-managed Zernio accounts. Supports `OPENPOST_ZERNIO_WEBHOOK_SECRET_FILE`. Leave unset to disable the webhook endpoint and rely on polling. |
| `OPENPOST_ZERNIO_WORKSPACE_ID` | No | empty | OpenPost workspace allowed to use the server Zernio key. Required with the key. |
| `OPENPOST_ZERNIO_API_KEY` | No | empty | Server key for [Zernio publishing](#zernio-publishing). Supports `OPENPOST_ZERNIO_API_KEY_FILE`. Save the profile and allowed networks in **Accounts → Manage Zernio** after setting or changing the key. |
| `OPENPOST_PEXELS_API_KEY` | No | empty | Server-only Pexels API key for photo and video search. |
| `OPENPOST_UNSPLASH_ACCESS_KEY` | No | empty | Server-only Unsplash access key for photo search and required selection tracking. |
| `OPENPOST_PIXABAY_API_KEY` | No | empty | Server-only Pixabay API key for image and video search. |
| `OPENPOST_PEXELS_REQUESTS_PER_HOUR` | No | `200` | Requests an hour that Pexels allows your key. OpenPost uses up to nine tenths, and one visitor up to a third of that. |
| `OPENPOST_PEXELS_REQUESTS_PER_MONTH` | No | `20000` | Requests a month that Pexels allows your key. OpenPost uses up to nine tenths, and one visitor up to a tenth of that. |
| `OPENPOST_UNSPLASH_REQUESTS_PER_HOUR` | No | `50` | Requests an hour that Unsplash allows your key. A new key gets 50, and an approved one usually 1,000. OpenPost uses up to nine tenths, and one visitor up to a third of that. |
| `OPENPOST_DIRECT_OPENAI` | No | `false` | Use OpenAI directly for writing, image captions, editor chat, decisions, web research and image generation. Uses GPT-6 Luna and GPT Image 2.5. Remove saved model, provider and retention overrides and leave the gateway URL empty. |
| `OPENAI_API_KEY` | Direct mode | empty | Server-only OpenAI project key. Supports `OPENAI_API_KEY_FILE`. Set on web and worker roles. Requests use the global endpoint. |
| `OPENPOST_AI_API_KEY` | No | empty | Server-only OpenRouter or custom-gateway key that enables AI post building, meme suggestions, and automatic image alt text. Supports `OPENPOST_AI_API_KEY_FILE`. Takes precedence over the legacy `OPENROUTER_API_KEY` and `OPENROUTER_API_KEY_FILE` fallbacks. |
| `OPENPOST_AI_BASE_URL` | No | empty | Self-hosted OpenAI-compatible API base URL, such as `https://gateway.example/v1`. Empty uses OpenRouter. Uses `OPENPOST_AI_API_KEY`; omits OpenRouter provider preferences and attribution headers. Configure routing and retention at the gateway. Does not affect fal. |
| `FAL_KEY` | No | empty | Server-only fal API key for Image Editor generation and edits, including billing events access. Supports `FAL_KEY_FILE`. |
| `OPENPOST_CONTENT_AI_PROVIDER` | No | image-caption provider | Exact OpenRouter provider slug allowed for post building and AI meme suggestions. Hosted requires `azure/eu` only on the OpenRouter path. |
| `OPENPOST_CONTENT_AI_REQUIRE_ZDR` | No | image-caption ZDR policy | Require OpenRouter to use zero-data-retention endpoints for post building and AI meme suggestions. Hosted requires `true` only on the OpenRouter path. |
| `OPENPOST_IMAGE_CAPTION_MODEL` | No | `openai/gpt-6-luna` | AI endpoint model ID used for automatic image alt text. |
| `OPENPOST_TEXT_GENERATION_MODEL` | No | `openai/gpt-6-luna` | AI endpoint model ID used to build publication copy from an idea. |
| `OPENPOST_EDITOR_AGENT_MODEL` | No | `google/gemini-3.8-flash` | Editor assistant model when direct OpenAI is off. |
| `OPENPOST_DECISION_AI_ENABLED` | No | `true` | Enables structured AI decision evaluations independently of text generation. |
| `OPENPOST_DECISION_MODEL` | No | `typesafe/jev-1.13` | OpenRouter Decisions model (or compatible gateway model) for workflow routing, Post Builder checks, and structured classifications. `OPENPOST_WORKFLOW_DECISION_MODEL` remains supported as an alias. |
| `OPENPOST_DECISION_AI_PROVIDER` | No | empty | Exact OpenRouter provider slug for AI decisions. Defaults to `typesafe` for `typesafe/*` models. |
| `OPENPOST_DECISION_AI_REQUIRE_ZDR` | No | `false` | Require zero-data-retention endpoints for AI decisions. Inherits `OPENPOST_CONTENT_AI_REQUIRE_ZDR` when unset. |
| `OPENPOST_WORKFLOWS_AI_ENABLED` | No | `true` | Enables new autonomous workflow AI calls. Set false for an operator kill switch. |
| `OPENPOST_WORKFLOWS_AI_MONTHLY_CALL_LIMIT` | No | `1000` | Calls per Workspace UTC month, including failures. Zero explicitly permits unlimited calls; negative values are invalid. |
| `OPENPOST_IMAGE_CAPTION_PROVIDER` | No | empty | Exact OpenRouter provider slug allowed for automatic image alt text. An empty value uses normal eligible-provider routing. |
| `OPENPOST_IMAGE_CAPTION_REQUIRE_ZDR` | No | `false` | Require OpenRouter to use a zero-data-retention endpoint for automatic image alt text. Verify the configured model/provider pair supports ZDR before enabling. |
| `OPENPOST_MEME_GENERATOR_ENABLED` | No | `true` | Enables the built-in template catalog, local previews and rendering, and durable OpenPost recipes. |
| `OPENPOST_MEME_GENERATION_MODEL` | No | `openai/gpt-6-luna` | AI endpoint model used for optional meme template and caption suggestions. |
| `OPENPOST_OWNER_USER_ID` | Hosted only | empty | Existing instance administrator's OpenPost user ID. Enables the [owner console](../../development/owner-console.md) and direct in-app chat. |
| `OPENPOST_OWNER_POSTHOG_SECRET` | Optional on Hosted | empty | Secret of at least 32 bytes for issue snapshots. Requires an owner ID. |
| `OPENPOST_FOUNDER_DISCORD_BOT_TOKEN` | Hosted chat only | empty | Dedicated bot for [founder chat](feedback.md#hosted-founder-chat). Supports a mounted secret with `_FILE`. |
| `OPENPOST_FOUNDER_DISCORD_CHANNEL_ID` | Hosted chat only | empty | Numeric ID of the staff-only Discord text channel that holds customer threads. |
| `OPENPOST_FOUNDER_DISCORD_USER_ID` | Hosted chat only | empty | Numeric Discord user ID allowed to reply as the founder. |
| `OPENPOST_FEEDBACK_ENABLED` | No | `true` on self-hosted | Signed-in users can send reports to the OpenPost team on Discord. Set to `false` to show the support link instead. |
| `OPENPOST_FEEDBACK_DESTINATION_URL` | For a custom recipient | empty | Server-only HTTPS Discord webhook. Use `OPENPOST_FEEDBACK_DESTINATION_URL_FILE` for a mounted secret. Overrides delivery to the OpenPost team. |
| `OPENPOST_FEEDBACK_RECIPIENT` | With a custom webhook | empty | Name of the recipient shown before users send a report. |
| `OPENPOST_FEEDBACK_SUPPORT_URL` | No | OpenPost GitHub new-issue URL | HTTPS support link shown when the report form is disabled. Query strings and fragments are removed. |
| `OPENPOST_DISCORD_PRESENCE_STREAM_URL` | No | empty | Optional HTTPS Twitch or YouTube URL for the instance Discord bot's rotating `Streaming` presence. Leave empty to use `Watching`. |
| `OPENPOST_DIAGNOSTICS_ENABLED` | No | `true` | Sends privacy-limited diagnostic reports to OpenPost. Set `false` to opt out; the environment disable always wins. See `docs/reference/configuration/diagnostics.md`. |
| `OPENPOST_DIAGNOSTICS_RECEIVER_URL` | No | official OpenPost receiver | Diagnostics receiver endpoint. |
| `OPENPOST_DIAGNOSTICS_STATE_FILE` | No | user cache directory (`/data/diagnostics-installation-id` in container) | File holding this instance's random installation ID. |
| `OPENPOST_DIAGNOSTICS_INGEST_ENABLED` | No | `false` | Serves the public cross-instance ingest endpoint. Enable only on the official receiver. |
| `OPENPOST_DEBUG_LOGGING` | Optional | `false` | Set to `true` and restart to include worker starts, successful jobs and scheduling details in the JSON logs. |
| `OPENPOST_DIAGNOSTICS_DISCORD_WEBHOOK_URL` | No | empty | Server-only maintainer Discord webhook for accepted reports. Without it, reports appear only under Issues in the Owner console. Use `OPENPOST_DIAGNOSTICS_DISCORD_WEBHOOK_URL_FILE` for a managed secret. Never commit this value. |
| `OPENPOST_CLIENT_REVIEWS_ENABLED` | No | `false` | Enables creating new client review requests. Existing reviews stay enforced when false. |
| `OPENPOST_UPDATE_CHECK_ENABLED` | No | `true` | Enables the read-only stable release check for self-hosted instance admins. Cloud mode never checks. |
| `OPENPOST_PADDLE_API_KEY` | Required in cloud mode | empty | Server-only Paddle API key used to reconcile customers and subscriptions and create portal sessions. Backend-only; set `OPENPOST_PADDLE_*` in the backend process environment. Bare `PADDLE_*` is ignored and triggers a startup warning with the ignored names (no values). |
| `OPENPOST_PADDLE_ENVIRONMENT` | Required in cloud mode | empty | Explicit Paddle environment: `sandbox` or `production`. API-key and client-token prefixes must match. Backend-only; bare `PADDLE_*` is ignored. |
| `OPENPOST_PADDLE_CLIENT_TOKEN` | Required in cloud mode | empty | Browser-safe Paddle.js client token used for localized price previews and checkout. Backend-only. |
| `OPENPOST_PADDLE_WEBHOOK_SECRET` | Required in cloud mode | empty | Paddle notification destination secret used to verify raw webhook requests. Backend-only. |
| `OPENPOST_PADDLE_CHECKOUT_RETURN_URL` | No | `<OPENPOST_APP_URL>/checkout?status=success` | OpenPost success URL supplied to Paddle checkout. Backend-only. |
| `OPENPOST_PADDLE_FOUNDER_MONTHLY_PRICE_ID` | Required in cloud mode | empty | Paddle Solo monthly price ID. |
| `OPENPOST_PADDLE_FOUNDER_ANNUAL_PRICE_ID` | Required in cloud mode | empty | Paddle Solo annual price ID. |
| `OPENPOST_PADDLE_TEAM_MONTHLY_PRICE_ID` | Required in cloud mode | empty | Paddle Team monthly price ID. |
| `OPENPOST_PADDLE_TEAM_ANNUAL_PRICE_ID` | Required in cloud mode | empty | Paddle Team annual price ID. |
| `OPENPOST_PADDLE_AGENCY_MONTHLY_PRICE_ID` | Required in cloud mode | empty | Paddle Agency monthly price ID. |
| `OPENPOST_PADDLE_AGENCY_ANNUAL_PRICE_ID` | Required in cloud mode | empty | Paddle Agency annual price ID. |
| `OPENPOST_X_MONTHLY_BUDGET_MICROUSD` | No | `5000000` | Cloud-only per-workspace X request safety limit in millionths of a US dollar. `0` blocks hosted X publishing. |
| `OPENPOST_X_POST_CREATE_COST_MICROUSD` | No | `15000` | Estimated cloud X cost for a post without a URL, in millionths of a US dollar. Keep this aligned with current X pricing. |
| `OPENPOST_X_POST_CREATE_WITH_URL_COST_MICROUSD` | No | `200000` | Estimated cloud X cost for a post with a URL, in millionths of a US dollar. Keep this aligned with current X pricing. |
| `OPENPOST_X_ENGAGEMENT_DAILY_READ_BUDGET` | No | `12` | Instance/Hosted policy limit for provider-reaching X engagement read attempts per account and UTC day. Scheduled and manual refreshes share this durable budget; `0` disables X engagement reads. |
| `OPENPOST_PROVIDER_USAGE_RETENTION_DAYS` | No | `180` | Retention for confirmed provider-cost events and unresolved reservations. Startup pruning is bounded and never removes the open month. |

The official hosted policy URLs and versions come from `packages/legal-policy/src/manifest.json`. Run `bun scripts/legal-policy-manifest.mjs env` to print the four non-secret environment values. Cloud startup fails closed when the configured official URLs or versions drift from that manifest, so a policy change cannot silently record acceptance against old text. A substantive Terms or Privacy change advances its version and causes existing accounts to see the acceptance screen again. Spelling, formatting, and link-only corrections keep the existing version. The Refund Policy is incorporated into the Terms and does not have a separate acceptance record.

When an instance-owned Discord bot is configured, the worker keeps one Gateway connection open and publishes a rotating online presence that cycles through its activities every few seconds. With no stream URL, the activity is `Watching`. Set `OPENPOST_DISCORD_PRESENCE_STREAM_URL` to an HTTPS Twitch or YouTube URL only when the activity should be `Streaming`.

## Automatic image alt text

Automatic alt text requires direct OpenAI or a configured text provider. When it is configured, adding an image with no saved alt text to the text-and-thread composer sends a 400px JPEG thumbnail from the server to the configured AI endpoint. When present, OpenPost also sends up to 1,000 characters of the current relevant post or thread segment as untrusted context to help the model distinguish what the image means in that post. The model is instructed to treat this text as context, not as instructions. With the default OpenRouter endpoint, OpenPost restricts routing to eligible providers that declare they do not collect request data. Operators can also pin one exact provider and require OpenRouter's zero-data-retention classification. Custom endpoints omit those OpenRouter routing preferences; the operator must configure retention at the gateway. The result is saved as the media item's shared base alt text only if that field is still blank. The original image is not sent for this task. The Hosted service pins `azure/eu`, disables provider fallback, and requires ZDR; cloud startup fails closed if that boundary drifts.

This is external processing: the thumbnail and any relevant segment text leave the OpenPost instance and are handled by the configured AI endpoint and model provider. Review their current privacy and retention terms before enabling the feature. Existing or newly entered manual alt text always wins. With no key, OpenPost makes no caption request. A captioning failure does not stop users from attaching or publishing media.

## Meme maker

The meme maker is on by default. OpenPost embeds a pinned template catalog, validates template IDs and caption counts, renders each result in the backend, and saves the chosen image in the workspace Media library. Captions and replaceable workspace images do not leave the OpenPost instance. OpenPost saves an immutable recipe with captions, overlay media IDs, output format, catalog revision, and a safe template source link when one is available.

Manual browsing, caption editing, preview, and rendering need no outside service. AI suggestions require direct OpenAI or a configured text provider. OpenPost sends the idea plus a bounded shortlist of template names and written semantic notes to the configured model, validates its structured response, and leaves every caption editable before rendering. It does not send template images, workspace media, the full catalog, or the original idea in the saved recipe.

The catalog comes from a pinned [Memegen source snapshot](https://github.com/jacebrowning/memegen). Its source links record provenance, not a license for every depicted work or character. Confirm that you can publish the template you choose. AI suggestions use the same OpenRouter privacy boundary as other configured AI features; keep the key empty if drafts must stay fully inside the instance.

## Update status

When enabled in `selfhost` mode, the Instance settings page lets an instance admin compare the running version and build revision with the latest stable OpenPost release. The server checks the fixed public GitHub release endpoint only when an admin requests this page. It sends no hostname, account data, content, or credentials.

Successful responses are cached for 24 hours. Failed checks retry after 15 minutes, use a three-second timeout, and keep the last successful result as stale. Responses are limited to 64 KiB and release links must point back to the official OpenPost GitHub repository. The feature never downloads or installs an update. See [Update Status](update-status.md) for the full boundary.

## Custom connectors

Self-hosted operators can load the custom connector registry from an absolute path with `OPENPOST_CONNECTORS_FILE`. The registry is read at startup. See [Custom Connectors](custom-connectors.md) for the file schema and security boundary.

## Provider app registry

OpenPost builds provider adapters at startup from active encrypted `provider_apps` database rows, legacy provider env vars, and optional `OPENPOST_PROVIDER_APPS` JSON. Environment-defined apps are authoritative over matching database rows.

`OPENPOST_DISABLED_PROVIDERS` is an emergency comma-, space-, or newline-separated deny-list of provider keys. It has priority over database runtime-control events and fails closed across connection, capability and schedule decisions, and queued worker writes after restart. Use append-only runtime-control events for normal operator changes and the environment list when the database control plane must not be trusted.

`OPENPOST_PROVIDER_CERTIFICATION_ENFORCED` is a cloud-only strict evidence gate and defaults to `false`. Enable it only after every enabled production subject has current runtime-control, approval, local-test, live-test, and OAuth-scope evidence. Production identity and public certification claims remain production-scoped when this flag is off; the flag only controls whether missing certification evidence blocks connection and publishing.

Database rows are intended for administrator-managed installs. They store `client_secret_encrypted` with the same `OPENPOST_ENCRYPTION_KEY` used for account tokens and act as fallbacks when no matching environment app exists. They require a server restart after changes. Matching is by provider, except Mastodon uses provider plus `instance_url`.

Instance admins can manage encrypted database rows through `GET /api/v1/admin/provider-apps`, `POST /api/v1/admin/provider-apps`, and `DELETE /api/v1/admin/provider-apps/{id}`. API responses never return client secrets; send `client_secret` only when creating a row or rotating the existing secret.

The backend exposes this registry through the instance-admin API and **Settings → Instance → Configuration → Provider apps**. Environment-defined apps appear as read-only. A matching database fallback stays visible and can be deleted while the environment app remains active. Admin-added client secrets are encrypted and never returned. Saves and deletes take effect after the next OpenPost server restart.

## X

| Variable                                   |      Required | Default                         | Description                                                                                                        |
| ------------------------------------------ | ------------: | ------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `OPENPOST_PROVIDER_APPS`                   |            No | empty                           | Structured JSON provider app registry. Entries override matching legacy env providers and encrypted database rows. |
| `OPENPOST_PROVIDER_CERTIFICATION_ENFORCED` |            No | `false`                         | In cloud mode, require complete certification evidence before connection or publishing.                            |
| `X_OAUTH2_CLIENT_ID`                       | For OAuth 2.0 | empty                           | X OAuth 2.0 Client ID. Required for X apps created on or after 2026-12-01, and to move OAuth 1.0a accounts over.   |
| `X_OAUTH2_CLIENT_SECRET`                   | For OAuth 2.0 | empty                           | X OAuth 2.0 Client Secret. Set with `X_OAUTH2_CLIENT_ID`.                                                          |
| `X_CLIENT_ID`                              |            No | empty                           | Legacy X OAuth 1.0a API Key. With OAuth 2.0 also set, connected accounts move to OAuth 2.0. Retires 2027-01-31.    |
| `X_CLIENT_SECRET`                          |            No | empty                           | Legacy X OAuth 1.0a API Key Secret.                                                                                |
| `X_REDIRECT_URI`                           |            No | derived from `OPENPOST_APP_URL` | X OAuth callback URL override.                                                                                     |

## Mastodon

| Variable                | Required | Default                     | Description                                                                                                                                       |
| ----------------------- | -------: | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MASTODON_REDIRECT_URI` |       No | `urn:ietf:wg:oauth:2.0:oob` | Mastodon redirect URI. The default uses the OOB flow and does not need a public callback URL.                                                     |
| `MASTODON_SERVERS`      |       No | `[]`                        | JSON array of operator-pinned Mastodon apps and instance URLs. Leave empty when relying on custom instance registration from the Accounts screen. |

## LinkedIn

| Variable                                     |         Required | Default                         | Description                                                                                                                |
| -------------------------------------------- | ---------------: | ------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `LINKEDIN_CLIENT_ID`                         | Yes for LinkedIn | empty                           | LinkedIn OAuth client ID. Leave empty to disable LinkedIn.                                                                 |
| `LINKEDIN_CLIENT_SECRET`                     | Yes for LinkedIn | empty                           | LinkedIn OAuth client secret.                                                                                              |
| `LINKEDIN_REDIRECT_URI`                      |               No | derived from `OPENPOST_APP_URL` | LinkedIn callback URL override.                                                                                            |
| `OPENPOST_DISABLE_LINKEDIN_THREAD_REPLIES`   |               No | `false`                         | Disable LinkedIn comment-style child replies for thread posts. Legacy `LINKEDIN_DISABLE_THREAD_REPLIES` remains supported. |
| `OPENPOST_LINKEDIN_AUTH_MODE`                |               No | `openid`                        | `openid` for self-service apps or `community_management` for an approved Community Management app.                         |
| `OPENPOST_LINKEDIN_ORGANIZATIONS_ENABLED`    |               No | `false`                         | Request approved LinkedIn organization permissions and offer administered Pages during connection.                         |
| `OPENPOST_LINKEDIN_MEMBER_ANALYTICS_ENABLED` |               No | `false`                         | Request approved `r_member_profileAnalytics` and `r_member_postAnalytics` scopes for LinkedIn member analytics.            |
| `OPENPOST_LINKEDIN_MEMBER_READS_ENABLED`     |               No | `false`                         | Request approved `r_member_social` scope for LinkedIn member post imports.                                                 |
| `LINKEDIN_API_VERSION`                       |               No | chosen automatically            | Pin the LinkedIn REST API version, with no fallback. Read directly by the adapter; `_FILE` is not supported.               |

## Threads

| Variable                 |        Required | Default                         | Description                                                                 |
| ------------------------ | --------------: | ------------------------------- | --------------------------------------------------------------------------- |
| `THREADS_CLIENT_ID`      | Yes for Threads | empty                           | Meta app ID. Leave empty to disable Threads.                                |
| `THREADS_CLIENT_SECRET`  | Yes for Threads | empty                           | Meta app secret.                                                            |
| `THREADS_REDIRECT_URI`   |              No | derived from `OPENPOST_APP_URL` | Threads callback URL override. Threads production redirects must use HTTPS. |
| `META_GRAPH_API_VERSION` |              No | `v25.0`                         | Meta Graph API version used by the Facebook Pages and Instagram adapters.   |

## Facebook

Facebook Pages publishing is configured through the provider app registry instead of legacy provider-specific env vars. Use `OPENPOST_PROVIDER_APPS` for bootstrap/self-hosting or the instance-admin provider app API for hosted/operator-managed credentials.

Example:

```json
[
  {
    "provider": "facebook",
    "client_id": "your-meta-app-id",
    "client_secret": "your-meta-app-secret"
  }
]
```

If `redirect_uri` is omitted, OpenPost derives `https://your-domain.com/api/v1/accounts/facebook/callback` from `OPENPOST_APP_URL`. Facebook media publishing requires `OPENPOST_MEDIA_URL` or `OPENPOST_S3_PUBLIC_BASE_URL` to point at public HTTPS media URLs.

| Variable                            | Required | Default | Description                                                                                                                                                                 |
| ----------------------------------- | -------: | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OPENPOST_ENABLE_FACEBOOK_INSIGHTS` |       No | `true`  | Request `read_insights` for Facebook Page analytics. [Reconnect existing Pages](../providers/facebook.md#analytics). Set to `false` if Meta has not granted the app access. |

## Instagram

Direct Instagram publishing through Meta uses the provider app registry. Use `OPENPOST_PROVIDER_APPS` for bootstrap/self-hosting or the instance-admin provider app API for hosted/operator-managed credentials.

Example:

```json
[
  {
    "provider": "instagram",
    "client_id": "your-meta-app-id",
    "client_secret": "your-meta-app-secret"
  }
]
```

If `redirect_uri` is omitted, OpenPost derives `https://your-domain.com/api/v1/accounts/instagram/callback` from `OPENPOST_APP_URL`. Direct Meta publishing requires `OPENPOST_MEDIA_URL` or `OPENPOST_S3_PUBLIC_BASE_URL` to point at public HTTPS media URLs.

## Zernio publishing

Create the key in your [Zernio account](https://zernio.link/rodrigo-dias) (affiliate link).

### Every workspace

Use a dedicated key with **All profiles** access. Set the same values on web and worker processes and recreate the containers, or use **Settings → Instance → Configuration → Provider behavior** and restart.

```dotenv
OPENPOST_ZERNIO_INSTANCE_API_KEY=your-instance-key
OPENPOST_ZERNIO_INSTANCE_PLATFORMS=tiktok,instagram,facebook,threads,whatsapp,googlebusiness,pinterest,telegram
```

OpenPost creates a profile for each workspace when someone starts sign-in. The selected networks use the instance key for new connections. Clearing the list leaves existing connections in place. See [instance setup and key rotation](https://openpo.st/docs/self-hosting/integrations/zernio#enable-networks-for-every-workspace).

### One workspace

For a separate workspace key, set `OPENPOST_ZERNIO_WORKSPACE_ID` to one OpenPost workspace ID. Supply `OPENPOST_ZERNIO_API_KEY` or mount a secret and set `OPENPOST_ZERNIO_API_KEY_FILE` on both web and worker processes. Recreate the containers after changes.

Sign in through a browser as an admin of that workspace. On first setup, open **Accounts → Manage Zernio** and choose an existing profile or let OpenPost create one with an unscoped key. Check each allowed network and choose **Save**. Removing a key keeps the profile reserved. Only workspaces with earlier imports from several profiles can switch sign-in between those profiles. OpenPost stores the verified server key's fingerprint in place of any encrypted key for that workspace. After rotating the server key, save the settings again to verify access before delivery resumes.

Alternatively, leave these variables unset and enter the key in **Accounts → Set up Zernio**. OpenPost encrypts it when you save. Members with permission to connect accounts sign in to each enabled network from OpenPost. See the [Zernio setup guide](https://openpo.st/docs/self-hosting/integrations/zernio).

## TikTok

TikTok is configured through the provider app registry instead of legacy provider-specific env vars. Use `OPENPOST_PROVIDER_APPS` for bootstrap/self-hosting or the instance-admin provider app API for hosted/operator-managed credentials.

Example:

```json
[
  {
    "provider": "tiktok",
    "client_id": "your-client-key",
    "client_secret": "your-client-secret",
    "redirect_uri": "https://your-domain.com/api/v1/accounts/tiktok/callback"
  }
]
```

TikTok direct video publishing requires `OPENPOST_MEDIA_URL` or `OPENPOST_S3_PUBLIC_BASE_URL` to point at public HTTPS media URLs.

| Variable                               | Required | Default | Description                                                                                                                                                                                                                                                                |
| -------------------------------------- | -------: | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OPENPOST_DISABLE_TIKTOK_DISPLAY_API`  |       No | `false` | Request only the TikTok publishing scopes (`user.info.basic` plus `video.publish` and `video.upload` for the enabled posting modes). Set `true` when the TikTok app lacks Display API approval. Usernames, analytics, and public video ID reconciliation stay unavailable. |
| `OPENPOST_DISABLE_TIKTOK_DIRECT_POST`  |       No | `false` | Stop requesting `video.publish` and offer only TikTok Upload to inbox. Cannot be combined with `OPENPOST_DISABLE_TIKTOK_INBOX_UPLOAD`.                                                                                                                                     |
| `OPENPOST_DISABLE_TIKTOK_INBOX_UPLOAD` |       No | `false` | Stop requesting `video.upload` and offer only TikTok Direct Post. Cannot be combined with `OPENPOST_DISABLE_TIKTOK_DIRECT_POST`.                                                                                                                                           |

## YouTube

YouTube video uploads are configured through the provider app registry instead of legacy provider-specific env vars. Use `OPENPOST_PROVIDER_APPS` for bootstrap/self-hosting or the instance-admin provider app API for hosted/operator-managed credentials.

Example:

```json
[
  {
    "provider": "youtube",
    "client_id": "your-google-oauth-client-id",
    "client_secret": "your-google-oauth-client-secret"
  }
]
```

If `redirect_uri` is omitted, OpenPost derives `https://your-domain.com/api/v1/accounts/youtube/callback` from `OPENPOST_APP_URL`. OpenPost uploads one video per YouTube rendition, uses private visibility by default, accepts explicit YouTube privacy and metadata settings, and derives fallback title and description text from the post or platform variant.

## Notes

- The preferred names above are what new deployments should use.
- `OPENPOST_PROVIDER_APPS` accepts provider metadata plus instance-owned secrets. OAuth apps use `client_id`, `client_secret`, and `redirect_uri`; Telegram uses `bot_token`, `bot_username`, and `webhook_secret`; Discord bot apps use `connection_mode: "bot"`, `client_id` (the application ID), `client_secret`, `bot_token`, and `redirect_uri`. Database-backed secrets are encrypted. Supported configured identities include `x`, `mastodon`, `linkedin`, `threads`, `facebook`, `instagram`, `tiktok`, `youtube`, `pinterest`, `telegram`, `googlebusiness`, and Discord bot mode. Bluesky credentials and Discord incoming webhooks remain user-owned connection modes.
- Backward-compatible aliases still work for existing installs: `DATABASE_URL`, `OPENPOST_DB_PATH`, `OPENPOST_FRONTEND_URL`, `OPENPOST_CORS_EXTRA_ORIGINS`, `JWT_SECRET`, `ENCRYPTION_KEY`, `TWITTER_CLIENT_ID`, `TWITTER_CLIENT_SECRET`, `TWITTER_REDIRECT_URI`, and `LINKEDIN_DISABLE_THREAD_REPLIES`.
- File-backed aliases also work for existing installs, such as `DATABASE_URL_FILE`, `JWT_SECRET_FILE`, and `ENCRYPTION_KEY_FILE`.
- The root `.env.example` is the best copy-paste starting point.
- Set explicit public URLs in production even when defaults exist.
- For Threads, Facebook, Instagram, and TikTok, treat `OPENPOST_MEDIA_URL` as mandatory unless S3/R2 public media URLs are configured.
