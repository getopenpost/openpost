# User feedback

On a self-hosted instance, **Send feedback** sends reports to the OpenPost team on Discord by default. Open the profile menu and select **Send feedback** to check who receives them. Closing the form sends nothing.

If you copied an older example with `OPENPOST_FEEDBACK_ENABLED=false`, remove that line or set it to `true` and restart. A saved value in **Settings → Instance → Configuration** takes precedence over the environment.

## Choose a destination

- **OpenPost team**. Leave the webhook and recipient empty. Your server needs HTTPS access to `https://app.openpo.st/api/v1/feedback/ingest`. The OpenPost server forwards the report to Discord without receiving the local account ID.
- **Your own team**. Set both values below and restart. Reports go only to your webhook. The form shows your recipient name before users send a report.
- **Support link only**. Set `OPENPOST_FEEDBACK_ENABLED=false` and restart. The link opens GitHub Issues by default. Set `OPENPOST_FEEDBACK_SUPPORT_URL` to use your own HTTPS support page.

For a custom destination, put an HTTPS Discord-compatible webhook URL in a file accessible to your server and worker.

```sh
OPENPOST_FEEDBACK_DESTINATION_URL_FILE=/run/secrets/openpost-feedback-webhook
OPENPOST_FEEDBACK_RECIPIENT="Example support team"
```

## What users send

Reports include the category, message and OpenPost version. Custom webhooks also receive the local user ID. Signed-in users can choose **Skip screenshot** to send text alone. Highlighting an area marks the full screenshot. Users can review or remove it before sending. Diagnostics are optional and have a separate preview.

OpenPost queues reports locally and retries failed deliveries. **Report received** confirms that the instance saved the report. Administrators can check the delivery job for failures. Reports queued for a custom webhook stay out of the OpenPost team's channel if you switch back to the default.

## Privacy limits

Diagnostics may contain:

- Current route path,
- the Svelte route template when known,
- viewport and browser family and version,
- up to 10 recent route paths,
- up to 15 failed OpenPost API requests with method, path, status, duration, and time,
- up to 10 client errors reduced to coarse messages.

Diagnostics never include cookies, headers, tokens, OAuth codes, request or response bodies, post text, uploaded files, arbitrary page state, full browser user-agent strings, local paths, private hosts, or query values. The browser sanitizes the report first and the server repeats validation before queueing and again before delivery.

Screenshots omit the feedback dialog, form controls, cross-origin images, and elements marked with `data-feedback-redact` or `data-feedback-ignore`. They use a pixel ratio of 1, are capped at 1600 by 1200 in the browser, and must pass the server's MIME, dimension, pixel, and 1 MiB encoded-image limits. A report body is capped at 2 MiB. Screenshot failure leaves the text report usable.

Normal logs contain job and destination failure status, not report diagnostics or provider response bodies.

Signed-in users can submit up to five reports per minute. Hosted also limits incoming self-hosted reports by IP address and across all instances.
