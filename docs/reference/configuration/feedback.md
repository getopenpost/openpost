# User feedback

On a self-hosted instance, **Send feedback** sends reports to the OpenPost team on Discord by default. Open the profile menu and select **Send feedback** to check who receives them. Closing the form sends nothing.

If you copied an older example with `OPENPOST_FEEDBACK_ENABLED=false`, remove that line or set it to `true` and restart. A saved value in **Settings → Instance → Configuration** takes precedence over the environment.

## Choose a destination

- **OpenPost team**. Leave the webhook and recipient empty. Your server needs HTTPS access to `https://app.openpo.st/api/v1/feedback/ingest`. The OpenPost server forwards the report to Discord. It never receives the name, email, workspace or account ID of the person who wrote it.
- **Your own team**. Set both values below and restart. Reports go only to your webhook. Reports include the name, email and workspace of the person who wrote them, so you can reply. The form shows your recipient name and says this before users send a report.
- **Support link only**. Set `OPENPOST_FEEDBACK_ENABLED=false` and restart. The link opens GitHub Issues by default. Set `OPENPOST_FEEDBACK_SUPPORT_URL` to use your own HTTPS support page.

For a custom destination, put an HTTPS Discord-compatible webhook URL in a file accessible to your server and worker.

```sh
OPENPOST_FEEDBACK_DESTINATION_URL_FILE=/run/secrets/openpost-feedback-webhook
OPENPOST_FEEDBACK_RECIPIENT="Example support team"
```

## What users send

Reports include the category, message and OpenPost version. Custom webhooks also receive the sender's name, email and current workspace, read from their account when the report is delivered. The queued job holds only the user and workspace IDs. Signed-in users can choose **Skip screenshot** to send text alone. Highlighting an area marks the full screenshot. Users can review or remove it before sending. Diagnostics are optional and have a separate preview.

OpenPost queues reports locally and retries failed deliveries. If Discord refuses or removes a custom webhook, replace it and restart the process that delivers reports. **Report received** confirms that the instance saved the report. Administrators can check the delivery job for failures. Reports queued for a custom webhook stay out of the OpenPost team's channel if you switch back to the default.

## Privacy limits

Diagnostics may contain:

- Current route path,
- the Svelte route template when known,
- viewport and browser family and version,
- up to 10 recent route paths,
- up to 15 failed OpenPost API requests with method, path, status, duration, and time,
- up to 10 client errors reduced to coarse messages.

Diagnostics never include cookies, headers, tokens, OAuth codes, request or response bodies, post text, uploaded files, arbitrary page state, full browser user-agent strings, local paths, private hosts, or query values. The browser sanitizes the report first and the server repeats validation before queueing and again before delivery.

Screenshots show the page as the user sees it, including profile pictures, post media and text in the composer and other fields. They omit the feedback dialog, passwords, one-time codes, card numbers, videos, embedded frames, and elements marked with `data-feedback-redact` or `data-feedback-ignore`. A picture from another server appears only if that server allows the browser to read it (CORS). Otherwise a profile picture shows its initials and other pictures stay blank. Screenshots use a pixel ratio of up to 2, are capped at 2400 pixels on the longest side in the browser, and must pass the server's MIME, dimension, pixel, and 1 MiB encoded-image limits. A report body is capped at 2 MiB. Screenshot failure leaves the text report usable.

Normal logs contain job and destination failure status, not report diagnostics or provider response bodies.

Signed-in users can submit up to five reports per minute. Hosted also limits incoming self-hosted reports by IP address and across all instances.

## Hosted founder chat

**Message Rodrigo** opens a private conversation tied to the signed-in person. It follows them across workspaces. Other workspace members cannot see it. With the Discord bridge configured, a new Cloud account opens a thread after email verification and acknowledgement of the current privacy policy. The thread title uses the display name or username and a conversation number, such as **Ana Dias · 42**. The private channel message includes the name, verified email, username if different, and signup time in the reader’s time zone. **View customer** opens the account in the [owner console](../../development/owner-console.md) when configured. Only the owner can view that record. Existing threads keep their original names.

No greeting is sent automatically. Existing accounts without a thread get one when they first write.

Write ordinary text in the thread to start the conversation or reply. The customer sees **New message from Rodrigo** in OpenPost, including during onboarding. Their replies appear in the same thread with their name and current workspace, if any. The customer needs no Discord account.

1. Create a dedicated Discord **text channel**. Deny View Channel to everyone except the founder, the bot and authorized support staff. Discord calls these threads public because everyone who can see the parent channel can see its threads. Never use a community channel.
2. Install a dedicated Discord bot. Enable **Message Content Intent** in the Developer Portal. Grant View Channel, Read Message History, Send Messages, Create Public Threads, Send Messages in Threads, Embed Links and Attach Files on that channel. See [Discord permissions](https://docs.discord.com/developers/topics/permissions) and [message content](https://docs.discord.com/developers/resources/message).
3. Enable Developer Mode in Discord, then copy the text channel ID and the founder’s _user_ ID. Set all three values on the Hosted web and worker processes and restart both.

```sh
OPENPOST_FOUNDER_DISCORD_BOT_TOKEN_FILE=/run/secrets/openpost-founder-bot
OPENPOST_FOUNDER_DISCORD_CHANNEL_ID="<private channel ID>"
OPENPOST_FOUNDER_DISCORD_USER_ID="<founder's Discord user ID>"
```

Verify a new test account and check that a single thread appears. Write there from the configured Discord account. Check the unread notice in OpenPost, open the conversation and reply. Confirm that the notice clears and the reply appears in the original thread. Only new text from that account is imported. Attachments, edits, deletions, bot messages and other staff replies do not sync back. Treat every text message you post in a customer thread as customer-visible.

The worker checks recent conversations about every ten seconds and older conversations less often. It uses the message history to catch up after outages. The app keeps the text and attachment indicators until account deletion. After successful delivery, it clears the queued screenshot and diagnostics from OpenPost. Discord retains its own copy. Deleting the OpenPost account does not remove the Discord thread.

Leave the three Discord values unset to disable the bridge. With `OPENPOST_OWNER_USER_ID` set, [the owner console](../../development/owner-console.md) still supports two-way text chat. Only the Discord bridge supports attachments. Leave the owner ID unset as well to disable new messages. Existing history stays readable. The web app offers a direct email link when chat is unavailable. The feedback webhook remains separate. Rotate the bot token without changing the channel or founder ID. Changing either ID blocks delivery to existing conversations to prevent forwarding private messages to a new recipient.
