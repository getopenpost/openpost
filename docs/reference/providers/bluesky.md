# Bluesky

This page is for users connecting a Bluesky account.

Bluesky is the simplest provider to enable.

## What you need

- A Bluesky account handle
- A Bluesky app password

## Setup

1. In Bluesky, open Settings.
2. Create an app password.
3. Connect the account in OpenPost using the handle and app password. Use the handle, not an account email: OpenPost reads the handle's DID document to find the personal data server (PDS) that hosts the account, so accounts on a self-hosted or third-party PDS connect the same way.

## Analytics

Analytics is an optional feature per connected Bluesky account. It starts off for a new account. Enable it after connection or in Account details. OpenPost collects follower, following, and post totals plus published-post likes, replies, reposts, and quotes when enabled. These counters come from Bluesky's public AppView endpoints and do not require another account permission. Disabling Analytics stops future Bluesky analytics collection without deleting stored metrics or revoking the app password.

## Comments and inbox

Direct messages and Comments and replies are separate optional features per connected Bluesky account. Each starts off for a new account. Enable them after connection or in Account details.

- Comments and replies: OpenPost can list replies, send replies, and delete replies posted by the connected account when enabled. Disabling it stops future Bluesky comment collection and reply actions without deleting stored replies or revoking the app password.
- Direct messages: OpenPost can collect and send Bluesky chat messages when enabled. Chat needs an app-password connection. Disabling it stops future message collection and sending without deleting stored messages or revoking the app password.

Availability for each feature depends on provider support, required scopes, and plan access as distinct facts.

## Grow

Grow is an optional feature per connected Bluesky account. It starts off for a new account. Enable it after connection or in Account details to discover candidates and follow them through OpenPost. Disabling Grow stops future discovery and follow checks without deleting stored recommendations or revoking the app password. OpenPost never follows automatically, each follow remains an explicit action and requires Grow to stay enabled.

## Notes

- No server-side OAuth app is required.
- OpenPost publishes 1–4 static images through `app.bsky.embed.images` and 5–10 static JPEG, PNG, or WebP images through `app.bsky.embed.gallery` (each gallery image includes alt text and aspect ratio). Videos use `app.bsky.embed.video`. Animated GIFs (up to 16 megapixels) are scaled within 1280x1280, transcoded to silent MP4s streamed through Bluesky's video service, and published as `app.bsky.embed.video` with `presentation: "gif"`.
- Bluesky video and GIF support is limited to one attachment per post in OpenPost, never mixed with images. Video and GIF uploads go through Bluesky's video service rather than the account's own PDS.
- A self-hosted PDS must answer over HTTPS on port 443 at the host root. OpenPost rejects PDS endpoints with credentials, paths, queries, fragments, or custom ports.
