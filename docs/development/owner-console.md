# Hosted owner console

Open **Settings → OpenPost → Today** (`/settings?tab=owner`). This is for the person running OpenPost Cloud. Organization owners and self-hosted administrators do not inherit that access.

## Provisioning

1. Apply schema migrations 0117 through 0122 with the normal Hosted migration step. They extend founder chat and store operator actions, email receipts, issue decisions and the GitHub sync checkpoint.
2. Set `OPENPOST_OWNER_USER_ID` on Hosted web and worker to the exact OpenPost user ID of an existing instance admin. Verify the account before enabling chat. A Discord ID, display name or email will not work. Restart both processes. The console requires that person's unscoped browser session and a current admin role on each request.
3. Sign in as the owner. Verify that Today loads, then try the same URL with a different administrator and a regular account. Neither should have the console or access to the owner API.
4. Use a verified test account for the first conversation. Send a message, check the unread notice in the customer app and reply there. Save a private note in the console and verify that it stays out of both customer and Discord history.

Clear the owner ID and the optional PostHog secret together to disable console access. A configured [Discord bridge](../reference/configuration/feedback.md#hosted-founder-chat) continues to work independently. Existing operator records survive a restart.

## Today

**Needs attention** shows when Discord alerts are delayed or the webhook needs replacing. Check **Issues** for missed reports and follow the [alert recovery steps](../reference/configuration/diagnostics.md#when-discord-alerts-stop).

- Customer activity compares daily signups, published posts and inbound messages across the last 14 UTC days. A post published to several destinations counts once. The subscription chart uses the latest 25 updated subscriptions, with scheduled cancellations in their own segment.
- **Needs a reply** includes unanswered messages. After four hours a waiting customer moves to high priority. A due reminder can bring a quiet conversation back. Today shows one task per person and favors a reply over outreach.
- A trial with no successful post gets a high-priority task after a recent failed delivery. Otherwise the final 48 hours flag missing connections or a missing first post. Recent contact, a scheduled reminder, cancellation or an ended trial can suppress these prompts. No automatic check-in is sent.
- A past-due subscription can prompt follow-up after the latest billing update. Open the customer to review the organization and prepare a message.
- Open high-priority and urgent issues appear separately so they remain visible during a long support queue.
- Counts use stored Paddle subscriptions per organization. Active subscriptions include paid periods scheduled to end. Canceling trials leave the active trial count. Ended subscriptions include canceled trials. Estimated monthly revenue uses known active USD list prices before discounts and tax, with annual prices divided by twelve. An unknown price hides the estimate.

### Test accounts

Find the verified person under **Customers**, review their email and memberships, then choose **Mark as test account** and record a reason. The label is reversible. It excludes the person and organizations they own from Today and billing summaries. Joining someone else's team does not exclude it. Test users remain searchable and can exchange messages. The label changes no permissions, charges or Paddle records. It does not put Paddle into sandbox mode.

## Customer actions

Conversations, reminders and session revocation belong to the person. Open the specific owned organization for access and billing. Temporary access applies the selected plan limits there for seven days without updating Paddle. It expires on read and can be removed early. It does not raise an account-wide workspace allowance.

Review Paddle changes in sandbox first. The backend checks the configured environment, requires a browser session created in the last 15 minutes and records the reason before writing. Review an eligible trial extension, cancellation at term end or reversal against the current subscription. Coupon creation targets one checkout price. Sending the code is a separate, editable message. Archiving stops new uses. Handle refunds and card changes in Paddle.

If a response is lost, refresh the subscription or coupon list. An unresolved operation stays pending until the provider confirms the effect. Compare the operation and provider records before retrying. Operator activity shows the latest 100 actions and excludes chat and private note bodies.

### Personal email

With Hosted Resend delivery and an HTTPS public URL, choose **Email** on a profile or **Email customers** in the directory. Select up to 20 people, write the subject and message, then review the addresses before sending. Each person receives an individual email from Rodrigo at `rodrigo@openpo.st`. Replies go to that mailbox. Chat and account emails keep their own delivery settings.

Use this for customer check-ins people expect. Test accounts are marked in the selection. Only verified addresses on non-admin accounts are eligible. If an address changes or someone opts out before confirmation, the whole batch is rejected. The worker checks again before delivery, and skips anyone who is no longer eligible. The opt-out applies only to founder email.

**Operator activity** records the subject, recipient and status. Provider acceptance does not guarantee inbox delivery. A retry of the same request reuses the batch and delivery IDs. Message bodies are cleared on completion, failure or skip.

## Issue sources

**GitHub.** The Hosted worker checks the public OpenPost repository every five minutes, even with Settings closed. It reads up to three pages of 100 entries per pass, skips pull requests and includes closed issues. After the initial import, it reads changes since the previous sync. The Issues page shows the last sync and reports delays. OpenPost retries automatically and honors GitHub rate limits. It never writes to GitHub.

**PostHog.** Configure an optional, dedicated `OPENPOST_OWNER_POSTHOG_SECRET_FILE` with at least 32 bytes of random secret material. Send an HTTPS POST to `/api/v1/integrations/posthog/issue` with `Authorization: Bearer <secret>` and JSON content. For internal error tracking alerts, send the event fingerprint as `fingerprint` instead of `id` and set `signal` to `created`, `reopened` or `spiking`. Use the same identity across alerts. New spikes and regressions reopen resolved issues. Map other sources to this minimal cumulative snapshot. For example, a test fixture could send the following body.

```json
{
  "id": "sample-issue",
  "region": "eu",
  "project": 123,
  "title": "Account connection failed",
  "seen": "2026-10-12T10:00:00Z",
  "occurrences": 31,
  "impact": 4,
  "version": "sample"
}
```

Use `us` or `eu` for the region and the source issue ID for `id`. Impact is the number of people affected. Three or more raises priority to high, ten or more to urgent. Keep raw stack traces, session URLs, credentials and customer data in the source system. Repeated snapshots do not add their counts together. The endpoint does not backfill old events.

**Diagnostics and feedback.** The [official receiver](../reference/configuration/diagnostics.md#the-official-receiver) groups reports from this deployment across releases and tracks distinct installations separately. Operator notes and priorities persist. Resolving a diagnostic keeps the affected releases and older stable builds quiet across installations, even after a later build reopens the issue. An explicit reopen clears that decision. HTTP status is part of the signature. A different status creates a separate issue. The receiver counts isolated provider failures and database version mismatches quietly, then opens an issue when three installations report the same problem within an hour. Reports that cannot prove their sender, including those of self-hosted instances, appear under the separate source **Unverified** after three networks report the same failure on one day. They never change an issue from another source. Errors that signed-in people's browsers report appear under **Browser errors**, without an alert. The feedback queue receives voluntary reports sent to the maintainer destination. Identical anonymous submissions for a release can share one record. Private self-hosted destinations stay local.

**Automatic priority.** New reports receive a priority from their source immediately. With a configured decision model, the Hosted worker reviews up to three unresolved reports each minute, except browser errors and unverified ones. The database fixes the priority of those two sources, so a worker of an older release skips them as well. It sends the source, category, initial priority and grouped counts of occurrences and impact. Only public GitHub issues include a title. Customer messages, notes and diagnostic details stay out of the model input.

The model chooses a priority and reason. High and urgent source signals retain their severity if the model recommends a lower level. New evidence can trigger another review. The worker limits failed attempts to three per input. Your priority changes take precedence until you choose **Automatic**.
