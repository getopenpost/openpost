# Billing And Usage Foundation

Hosted service billing uses saved plan limits and durable usage counters. The backend does not call Paddle on normal API requests.

## Hosted waitlist

`OPENPOST_HOSTED_WAITLIST_ENABLED` defaults to `true` in Cloud, so a new Hosted environment starts closed. Check the deployed setting to confirm whether registration is open. While the waitlist is on, `/register` collects only an email. Self-hosted instances ignore this setting. Existing users can sign in; password registration and OIDC account provisioning are closed, including an OIDC callback started before the waitlist was enabled. Existing unverified accounts can still verify their email.

`POST /api/v1/auth/waitlist` normalizes and deduplicates addresses in `hosted_waitlist_entries`. It creates no account, verification email, session, or billing record. The email and creation time are committed with a `waitlist_notification` job. The worker sends the email to `OPENPOST_BILLING_DISCORD_WEBHOOK_URL`, the same destination used for payment events, with Discord mentions disabled. Configure that secret on workers as well as web processes. Failed deliveries retry up to ten times; emails remain saved if all attempts fail. A delivery interrupted after Discord accepts it can appear twice.

For a private Hosted trial while the waitlist stays open, generate 32 random bytes as 64 lowercase hex characters. Set `OPENPOST_HOSTED_SIGNUP_LINK_SHA256` on web to the hex SHA-256 digest of that text, without a trailing newline. Share `https://app.openpo.st/register?plan=founder&billing_period=monthly#signup=<code>` privately. Anyone with the link can sign up until the digest changes or is removed. Keep the code out of source control and logs.

The browser removes the fragment before startup and sends the code in a two-hour Secure cookie scoped to the auth API. The server checks it on configuration, password signup, explicit OIDC signup and callback. Private signup still requires a signed plan choice and the usual account checks. Workspace invitations remain a separate flow. To revoke access, remove or rotate the digest and restart web.

[Migrate the database](backend.md#schema-and-upgrades) before starting web and worker roles. To open registration, set `OPENPOST_HOSTED_WAITLIST_ENABLED=false` on all roles and restart them. Remove the override and restart to close sign-up again. Opening restores the plan selection and verification flow without deleting waitlist entries. Pending notifications continue to run after reopening. The waitlist has no launch-mail sender or admin UI; use the stored list for the later launch announcement.

For manual recovery after fixing the webhook configuration, select failed `waitlist_notification` jobs in the database and reset their status to `pending`, attempts to `0`, and `run_at` to the current time. Sent entries are skipped using `notified_at`. Delete an entry by its normalized email if someone asks to leave the list; a queued notification for a deleted entry is skipped.

## Current pieces

- `packages/plan-catalog/src/catalog.json`: the versioned source for hosted plan names, monthly and annual USD list prices, limits, trial length, card requirement, and amount due when the trial starts. Frontend and marketing code read it directly; `scripts/plan-catalog.mjs` generates the Go projection and checks for drift.
- `POST /api/v1/billing/purchase-choice`: creates or revalidates a signed 24-hour continuation for one canonical plan and billing period. The response carries the exact catalogue version, list price, trial, card, due-today, and expiry facts shown during signup.
- Hosted password and explicit identity-provider signup require that purchase choice. Password signup carries it through email verification; identity-provider signup validates it before redirecting and rebuilds the stored onboarding return path from the verified claims. The browser replaces a missing, invalid, expired or mismatched choice with the plan in the address, or Solo monthly, so signup never sends anyone back to pricing. The choice made on the payment page is the one that counts.
- `POST /api/v1/billing/welcome`: confirms the first Workspace name and exact signed purchase choice. It creates the Organization, Workspace, Owner memberships, and bound checkout attempt in one transaction. An exact retry returns the same attempt; a replay with different Workspace, plan, period, or return path fails closed.
- PostgreSQL serializes first-Workspace confirmations by user before reading the checkout attempt or membership state. Different confirmation keys for one user cannot create separate first Workspaces.
- `GET /api/v1/billing/checkout/{attempt_id}`: resumes the browser-safe checkout configuration for the authenticated user who created the attempt. It never creates another Workspace or checkout attempt.
- `GET /api/v1/workspaces/{id}/setup`: projects the current user's applicable setup guidance from the Workspace name, active destinations, and scheduled or submitted Publications. It stores no separate onboarding state. A plan is not a setup step: a Workspace without one does not open. Workspace administrators and editors receive only destination and Publication actions they may perform; viewers receive no setup steps or actions. The composer and Settings surfaces re-read this projection after refresh and return flows.
- `entitlements.Service`: evaluates plan limits and keeps self-hosted defaults unlimited.
- `usage_counters`: monthly durable counters keyed by workspace, metric, and UTC month.
- `billing_customers`: Paddle customer mirrors keyed by organization, with no payment-card data.
- `billing_subscriptions`: current Paddle subscription snapshots keyed by organization, fenced by Paddle's `updated_at` value so an older fetch cannot replace a newer recovery state.
- `billing_checkout_attempts`: opaque OpenPost checkout attempt mapping, including the selected Paddle price, product plan, billing period, and a unique confirmation key for first-Workspace retries.
- `billing_webhook_events`: webhook event ledger for idempotent Paddle processing, including Paddle's event occurrence time and OpenPost's processing time.
- `GET /api/v1/organizations/{id}/billing/status`: returns the local subscription snapshot and current-month usage counters for an organization.
- `POST /api/v1/organizations/{id}/billing/checkout`: records an opaque checkout attempt and returns the Paddle.js environment, browser-safe client token, selected price, period price map, authenticated email, and OpenPost return URL.
- `POST /api/v1/organizations/{id}/billing/portal`: creates a fresh, short-lived Paddle customer portal session after organization-admin authorization.
- Workspace billing endpoints resolve the same organization-scoped contract for web and CLI clients. `POST /api/v1/billing/portal` accepts `purpose: "update_payment_method"` to return only the exact subscription's payment-method form.
- `POST /api/v1/billing/paddle/webhook`: verifies the raw request body and `Paddle-Signature`, stores each event once, and queues canonical reconciliation.
- Cloud mode reads `billing_subscriptions.entitlement_snapshot` for organization-scoped quota checks.
- Workspace creation checks `LimitWorkspaces` before inserting a new workspace. In cloud mode, users get a one-workspace bootstrap allowance before checkout; after a subscription is active, workspace creation uses the active organization subscription snapshot.
- Provider connection flows check `social_accounts` before inserting a new active social account.
- Workspace invitation creation checks `team_members` before issuing a link. The check counts active members plus non-expired pending invitations so a plan cannot over-reserve seats.
- Media uploads check `media_bytes_uploaded_monthly` and `media_bytes_stored`. Successful new uploads increment monthly uploaded-byte usage. Before fetching remote library media, the server reserves the smaller of the remaining allowance and the file limit in a pending attachment. A declared length reduces that reservation. The final transaction replaces the reservation with the saved size. Failed or duplicate imports release the reservation. After an interruption, remote reservations stop counting toward both limits after 30 minutes. The next remote import or cleanup sweep removes the expired rows. Signed uploads keep their separate expiry. A small multipart upload can still reuse an existing library file when the workspace is full.
- Scheduled single posts and threads check `scheduled_posts_monthly` before inserting posts or jobs; successful scheduled creates increment monthly scheduled-post usage.
- The publishing worker admits `provider_write_calls_monthly` through an atomic counter update before dispatch. Finite `published_posts_monthly` limits reserve one unit per logical provider write in `monthly_usage_reservations`, atomically with dispatch admission. Acceptance commits the unit; a definite failure returns it. Pending and ambiguous writes retain their unit, and retries and reconciliation reuse the original receipt. These finite counters include unresolved reservations. Unlimited publishing records successful posts after provider acceptance.
- When cloud mode has X configured, the publisher creates a durable cost reservation before each X post-create request. It classifies posts with and without URLs using operator-configured prices, then atomically checks confirmed cost plus reservations against a per-workspace monthly safety limit.
- A confirmed provider success turns the reservation into an immutable estimated-cost event. A definite provider error releases it. A network, timeout, response-decoding, or other ambiguous result remains reserved without being reported as confirmed billed cost.
- `provider_usage_period_counters` keeps reconciled UTC-month confirmed and reserved totals for fast workspace-visible reads. Startup reconciliation rebuilds the open month from immutable events and active reservations; bounded pruning never removes open-month events or reservations.
- Provider cost estimates are separate from product subscriptions and entitlement counters. They are a guardrail, not an invoice. X pricing and the X Developer Console remain authoritative.
- Self-hosted mode never installs a provider-cost policy, so these counters cannot block self-hosted publishing.

## Hosted X cost guardrail

The X guardrail is active only when both conditions are true:

1. `OPENPOST_EDITION=cloud`
2. An X adapter is configured

Publication reservations use a hashed key derived from the workspace, durable job execution, subject, and request phase. Analytics reservations use a fresh request key after checking the stored daily cadence.

Tagged-user resolution reserves the X user-read cost before looking up deduplicated, uncached handles. Cached handles and numeric IDs do not trigger reads. Lookups use the same user-read price as analytics. Partial or ambiguous responses keep the reservation as unresolved exposure.

All reservations store the provider, priced operation, units, unit price, estimated cost, and UTC occurrence time. They do not store post text, provider tokens, or provider response bodies.

The default per-workspace budget is $5.00 per UTC month. A request that would make confirmed cost plus reservations exceed the budget is rejected before the provider call. `0` blocks all hosted X publishing and analytics reads. Prices and budgets use millionths of a US dollar so calculations stay integer-only:

- `OPENPOST_X_MONTHLY_BUDGET_MICROUSD=5000000`
- `OPENPOST_X_POST_CREATE_COST_MICROUSD=15000`
- `OPENPOST_X_POST_CREATE_WITH_URL_COST_MICROUSD=200000`

Analytics estimates use $0.005 per requested post and $0.010 per requested user, reviewed against the [X pricing catalogue](https://docs.x.com/x-api/getting-started/pricing) on October 10, 2026. The estimate does not assume the app-owner discount or best-effort UTC-day deduplication. Account and post reads use a daily cadence, including manual refresh. Posts stop routine collection after seven days. Partial responses and transport failures retain the full reservation as unresolved exposure. Permission, readiness and feature gates run before reservation and provider I/O.

Review these prices when X changes its pay-per-use catalog. OpenPost exposes confirmed cost estimates and unresolved reserved exposure under **Settings → Organization → Plan & usage**. Reserved exposure protects the safety limit after an ambiguous result, but it is not presented as billed cost. X pricing and the X Developer Console remain authoritative.

## Monthly metrics

Initial metrics match the production-readiness plan:

- `scheduled_posts_monthly`
- `published_posts_monthly`
- `media_bytes_uploaded_monthly`
- `media_bytes_stored`
- `provider_write_calls_monthly`
- `social_accounts`
- `workspaces`
- `team_members`

## Next enforcement points

- Approval workflows, shared calendars, or other future team-only features should use the same entitlement service instead of checking plan IDs directly.

## Paddle configuration

Hosted/cloud deployments need the complete set below. Set it in the backend process environment or through **Settings → Instance → Configuration → Billing** - this is the single runtime location. In local devenv, use `apps/server/.env`; in Docker/production, use the backend container environment. Bare `PADDLE_*` without the `OPENPOST_` prefix is never consumed and triggers a startup warning that lists the ignored names without printing values. An instance administrator can intentionally override an existing environment value; the screen names the environment source and labels the override before and after saving. Database-backed secrets are encrypted and write-only, and every saved change requires a server restart. In cloud mode the backend validates all required Paddle variables at startup and fails with the exact missing `OPENPOST_PADDLE_*` names without printing secret values.

This integration replaces Whop billing. Before upgrading an existing cloud deployment, create the Paddle products and prices, configure the notification destination at `/api/v1/billing/paddle/webhook`, and migrate each active customer to a Paddle subscription. OpenPost keeps old Whop subscription rows as historical data, but only Paddle subscriptions grant cloud entitlements after this release.

- `OPENPOST_PADDLE_API_KEY`
- `OPENPOST_PADDLE_ENVIRONMENT`
- `OPENPOST_PADDLE_CLIENT_TOKEN`
- `OPENPOST_PADDLE_WEBHOOK_SECRET`
- `OPENPOST_PADDLE_CHECKOUT_RETURN_URL`
- `OPENPOST_PADDLE_FOUNDER_MONTHLY_PRICE_ID`
- `OPENPOST_PADDLE_FOUNDER_ANNUAL_PRICE_ID`
- `OPENPOST_PADDLE_TEAM_MONTHLY_PRICE_ID`
- `OPENPOST_PADDLE_TEAM_ANNUAL_PRICE_ID`
- `OPENPOST_PADDLE_AGENCY_MONTHLY_PRICE_ID`
- `OPENPOST_PADDLE_AGENCY_ANNUAL_PRICE_ID`

`OPENPOST_PADDLE_ENVIRONMENT` must be exactly `sandbox` or `production`. The API-key and client-token prefixes must match the selected environment, which prevents a sandbox browser from sending a checkout to the live catalog or the reverse.

`OPENPOST_PADDLE_CHECKOUT_RETURN_URL` is the OpenPost checkout completion URL. It normally points to `/checkout?status=success`; OpenPost then waits for the signed webhook and local subscription reconciliation before granting access.

Checkout endpoints return `503` when Paddle is missing required configuration such as `OPENPOST_PADDLE_CLIENT_TOKEN`, an explicit environment, or a monthly/annual price ID. User input errors, such as an unknown OpenPost plan ID, remain `400`.

## Billing data and portal boundary

The billing status API reads the local Paddle subscription and customer mirrors plus OpenPost usage counters. It returns the billing contact only when a Paddle customer snapshot contains an email. It does not synthesize missing plan, status, date, limit, contact, or amount facts. OpenPost has no dedicated payment-method, card, invoice, or receipt records. Raw provider payloads remain available for reconciliation and audit, but the product does not parse them into locally managed payment methods or invoice documents.

Portal requests accept `manage`, `update_payment_method`, `cancel_subscription`, `invoices`, or `billing_details`. Paddle currently returns purpose-specific subscription URLs for payment-method updates and cancellation. The service verifies that such a URL belongs to the local subscription. Invoices and billing details use Paddle's general portal because Paddle does not expose purpose-specific URLs for them. A missing exact link also falls back to the general URL. The response reports `used_generic_fallback`, and every request creates a new temporary session whose URL is not persisted.

The browser sends only the opaque checkout attempt ID in Paddle custom data. It initializes Paddle.js with the server-selected environment and mounts Paddle's one-page inline form in the OpenPost checkout page. OpenPost owns the plan choice, the summary, and the loading and error states. Paddle owns the card fields and the final localized totals: `lib/checkout-quote.ts` reads them from Paddle's events, and the form stays covered until Paddle has priced the plan that is selected.

Every choice on the page creates or reopens the attempt for that plan and period, then moves the open form with `updateCheckout`, so a typed card survives. Only the latest request may change the page. Reopening an attempt also replaces its return path. Billing status names the last unpaid choice (`chosen_plan_id`), so someone who comes back without a plan in the address continues with it. A second checkout for an Organization that has a plan answers `409 plan_active`, and the page opens the app instead.

Paddle has no custom fields or custom CSS. It allows fixed colours, corners, sizes and a short list of fonts, one style per Paddle account. `bun scripts/paddle-checkout-style.ts --key-file <path>` applies our default theme to it with a key that has `checkout_settings.read` and `checkout_settings.write`. Run it for sandbox and live after changing the default theme. The form always uses Paddle's light mode on a white card, because its dark mode without our style is hard to read.

Set both the minimum and maximum quantity to `1` on every Paddle plan price. OpenPost subscriptions are workspace plans rather than per-seat line items, so allowing Paddle's default maximum of `100` exposes an invalid quantity stepper at checkout.

Webhooks may be duplicated or arrive out of order. The worker therefore retrieves the current Paddle customer, subscription, or completed transaction before writing local mirrors. Event `occurred_at` is retained for delivery audit, but it never overrides a newer canonical subscription snapshot. The subscription mirror applies only a strictly newer Paddle `updated_at` value; an identical snapshot is an idempotent no-op, and conflicting payloads with the same provider version fail closed.

## Changing plan or billing period

`POST /api/v1/organizations/{id}/billing/plan/preview` and `POST /api/v1/organizations/{id}/billing/plan` move the existing Paddle subscription to another catalogue price. Both require an organization owner or admin and live in `billing/plan_change.go`. The service reads the current subscription from Paddle first, so a late webhook cannot decide the outcome.

- A trial uses `do_not_bill`, the only mode Paddle accepts there. The trial end stays the same and the new price starts with the first payment.
- An active plan uses `prorated_immediately` with `prevent_change`, so a declined payment leaves the plan as it was. Credit larger than the charge goes to the customer's Paddle balance, pays later bills, and is not refunded.
- Amounts come from Paddle's preview, never from the catalogue. The change request repeats `due_now` and the currency as `expected_due_now` and `expected_currency`. The service previews again and answers `409 plan_change_amount_changed` when the amount moved by more than a thousandth of the new recurring price, or two of the currency's lowest unit if that is more. That covers unused time shrinking while someone reads the dialog.
- Refusals are `409` with a stable `plan_change_*` code: same plan, failed payment, scheduled cancellation, about to renew, another change running, declined payment, administrator plan, or a smaller plan that the organization does not fit. Only limits that shrink are checked. People count active members plus open invitations.
- Paddle allows a change while a cancellation is scheduled but keeps the cancellation, and it cannot clear both in one request. OpenPost refuses; **Don't cancel** in the customer portal removes it.
- A session advisory lock per organization keeps two changes apart without holding a transaction open while Paddle collects the payment. The returned subscription is reconciled at once. The later webhook is a no-op.

When a completed transaction names an open checkout but Paddle has not linked the subscription yet, its job waits at least a minute before reading Paddle again, within the normal retry limit. If the subscription omits the checkout ID, the linked transaction can supply it.

The checkout still fixes the price of a subscription's first snapshot. Once the subscription is bound to its checkout attempt, reconciliation accepts any catalogue price and takes the plan and period from it. The attempt keeps the original choice.

## Rotating the Paddle API key

Paddle API keys expire after 90 days unless you choose another date or no expiry when you create them. An expired key cannot be extended. Webhooks still arrive because they use a separate secret, but every `billing_paddle_webhook` job fails with `request_error.forbidden` and paid checkouts never gain access. Create the production key without an expiry, or record the date and replace the key before then.

A forbidden response stops that job immediately. The worker logs the key warning once per process.

The key needs read access to customers, subscriptions and transactions, plus write access to subscriptions and customer portal sessions. Set the new key on web and worker and restart both. To recover checkouts that failed in the meantime, first cancel any duplicate subscriptions in Paddle, then reset the failed `billing_paddle_webhook` jobs for the subscription you kept: `status` to `pending`, `attempts` to `0`, and `run_at` to the current time.

## Failed-payment recovery

Paddle changes an automatically collected subscription to `past_due` after a failed payment and runs the recovery schedule configured for the Paddle account. OpenPost does not invent a payment deadline because retry timing and the final action can differ by account. It records when the current canonical `past_due` state began, restricts paid-plan actions immediately, and shows the issue to every affected organization member.

Organization owners and admins can start recovery in one action. OpenPost creates a new Paddle portal session for each click, requests links for the exact local subscription, and verifies that Paddle returned the same customer. It returns the exact temporary `update_subscription_payment_method` URL when Paddle provides one, or the new general portal URL as a safe fallback. The URL is never stored. Members without billing permission see the same account-wide state and are told to contact an organization owner or admin.

Paddle remains the source of truth after the payment method changes. The notice stays visible until a signed webhook job fetches a strictly newer canonical subscription with `active` status. That recovery clears `past_due_since` and restores paid-plan access. A stale or repeated `past_due` event cannot reinstate the failure after the newer active snapshot has been saved.

See Paddle's documentation for [`past_due` subscription recovery](https://developer.paddle.com/webhooks/subscriptions/subscription-past-due/), [webhook delivery and ordering](https://developer.paddle.com/webhooks/about/how-webhooks-work/), and [temporary payment-method portal links](https://developer.paddle.com/build/subscriptions/update-payment-details/).

## Workspaces without a plan

On Hosted, `workspaceaccess` refuses creating content and connecting accounts (`LevelEdit` and `LevelConnect`) in a Workspace without a plan. The answer is `403` with the code `plan_required`, for browser sessions, API tokens, MCP and external applications alike. Reading, managing and deleting the Workspace stay open. `entitlements/plan.go` decides whether a plan covers it; `past_due` counts, so a failed payment locks nobody out while Paddle retries.

Workspace reads carry `plan_required`. The web app sends such a Workspace to `/checkout` and opens only the Settings tabs in `planlessSettingsTabs`, so nobody has to pay to export or delete an account. Self-hosted instances never require a plan.

## Billing messages on Discord

`OPENPOST_BILLING_DISCORD_WEBHOOK_URL` receives one message per change. Paddle sends several events for one change, so an event only means "look again": `billing/discord.go` compares the stored subscription with `billing_subscriptions.announced`, records the difference, and sends what changed. A failed delivery gives the change back for the retry. Renewals send nothing. A new Paddle customer means that someone opened the checkout; its job runs again an hour later and speaks only if they still have no plan.

## Access by subscription state

Access is granted only for `active` and `trialing` subscriptions. A scheduled cancellation keeps access while Paddle still reports one of those states. `past_due`, paused, and canceled subscriptions do not grant paid-plan access. API handlers consume the local snapshot only.

See the [canonical Hosted service pricing](https://openpo.st/pricing) for current plan names, prices, trial terms, and limits.

## Hosted packages

The catalog offers Solo, Team, and Agency at $29, $59, and $99 monthly, or $290, $590, and $990 annually. Each includes every current product feature. Solo keeps the internal plan ID `founder` and the `OPENPOST_PADDLE_FOUNDER_*` configuration names; its customer-facing name is Solo. Starter and Pro are no longer selectable.

An organization pays one subscription. Solo includes one workspace, Team three, and Agency ten. Each workspace has 10 active social accounts, 500 scheduled publications per calendar month, 10 GB of stored media, and 10 GB of uploads per calendar month. People limits are also per workspace: one on Solo, five on Team, ten on Agency. Active members and outstanding invitations consume those places, including the owner. These workspace limits are independent.

A scheduled publication consumes one unit in its scheduled UTC month, including when it contains multiple destinations or thread entries. Canceling or rescheduling does not refund a consumed unit. Annual billing does not combine monthly allowances. The internal metric remains `scheduled_posts_monthly`. AI writing has no separate invoice or credit pack. There is no automated usage billing; the existing X publishing safety budget remains separate from subscription limits.

When releasing this catalog, create six matching Paddle prices with the listed USD amounts, monthly or annual recurrence, a 14-day trial, and quantity fixed to one. Update the six configured price IDs before accepting purchases. Existing Paddle prices do not change when the JSON catalog changes. Remove the retired Starter and Pro configuration. Confirm each checkout's displayed and charged amount in Paddle sandbox before production rollout. This catalog version invalidates signed purchase choices from earlier versions; visitors must select a current plan again. No subscription migration runs automatically. Roll back the catalog and price configuration together if reverting this release.

### AI allowance

The paying organization shares one allowance across all workspaces.

- Solo includes up to $10 of AI a month.
- Team includes up to $20 of AI a month.
- Agency includes up to $35 of AI a month.

The trial includes $3 in total. Monthly and annual subscriptions reset at 00:00 UTC on the first of each month without rollover. An older snapshot without `ai_usage_monthly_usd` uses the catalog for that plan. Retired Starter gets $10 and Pro gets $20. Unknown plans without a limit get no allowance. Self-hosted installations use their own providers without this limit.

Before dispatch, the Hosted client reserves the estimated cost against the organization's period in PostgreSQL. It settles the receipt at the provider's price when known. `ai.paidRequest` counts every request that leaves the server. One the provider refused, failed or never received costs nothing. One without an answer counts at the estimate, also when a repeated request succeeds, because the provider may have done both. A price above three times the estimate (and above $0.50) is treated as a provider mistake, logged, and counted at that amount.

The allowance counts what the provider may charge, so it stays the most an organization can spend. A picture that could not be saved still counts. One fal reports as failed doesn't, unless fal names a price for it. Queued pictures hold their estimate until the price arrives. The hourly cleanup settles estimates nobody settled within an hour, and a later price still replaces them in the original period. Deleting a workspace never refunds a receipt. The worker prunes periods and receipts after 13 months. The provider ledgers continue to record individual calls for the admin report.

Automatic work stops at 80%, including image descriptions the composer starts itself. Organization admins and owners get notifications at 80% and 100% of settled spending and see amounts in billing status. Other members see availability. Synchronous refusals return HTTP 402 with `reset_at` when known. The code is `ai_allowance_used`, or `ai_allowance_busy` when calls still running hold the rest. Workflows wait until the reset, or five minutes in the second case. The workflow sweep resumes waiting runs early when a tenth of the allowance is free again, for example after a change to a bigger plan. The per-workspace X safety budget stays separate.
