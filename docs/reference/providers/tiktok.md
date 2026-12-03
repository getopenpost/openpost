# TikTok

This page is for operators configuring TikTok and users connecting an account.

TikTok supports video and photo posts through OAuth and the Content Posting API.

## Check Direct Post eligibility first

TikTok's [Content Sharing Guidelines](https://developers.tiktok.com/doc/content-sharing-guidelines/) require Direct Post applications to serve a broad audience. An app used only to publish to accounts you or your team manage is not eligible for approval. A self-hosted app can qualify if its actual intended use meets TikTok's requirements; self-hosting alone does not decide eligibility.

Unaudited Direct Post apps can publish only with `SELF_ONLY` visibility, and their posting accounts must be private. Public Direct Post requires a successful TikTok audit. Connecting an account or saving valid credentials does not grant this approval. Upload sends videos to the creator's TikTok inbox for completion and has separate product and scope requirements.

## What you need

- TikTok developer app
- Login Kit and Content Posting API access
- Social app entry with provider key `tiktok`
- Callback URL: `https://your-domain.com/api/v1/accounts/tiktok/callback`
- Public `OPENPOST_MEDIA_URL` or S3/R2 public media URL for Direct Post media URLs
- Publishing scopes: `user.info.basic`, plus `video.publish` for Direct Post and `video.upload` for Upload, plus photo-post access when using image posts
- Optional Display API scopes: `user.info.profile` (username), `user.info.stats` (account analytics), `video.list` (video metrics and public video ID reconciliation)

Example `OPENPOST_PROVIDER_APPS` entry:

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

## Support and limits

- New destinations default to Direct Post. Choose Upload explicitly to send a video to the TikTok inbox without publishing it.
- Direct Post supports one video.
- Inbox upload supports one video when enabled.
- Supports 1-35 JPEG or WebP photos, up to 20 MB each, when TikTok app access allows the photo-post path.
- Photo descriptions support up to 4,000 characters; video captions support up to 2,200 characters.
- Text-only posts are not supported.
- Pull-from-URL media must use public HTTPS URLs under a URL prefix or domain verified in the TikTok developer console.
- Test the real app and account after TikTok approves access.
- For Direct Post video, destination settings include a video preview for selecting the TikTok cover frame.

## Analytics

Analytics is an optional feature per connected TikTok account. It starts off for a new account. Enable it after connection or in Account details. OpenPost uses `user.info.stats` for follower, following, likes, and video totals and `video.list` for published-video likes, comments, shares, and views when enabled. Reconnect accounts created before these scopes were added. Disabling Analytics stops future TikTok analytics collection without deleting stored metrics or revoking authorization.

Direct messages, Comments and replies, and Grow are not available for TikTok. Analytics availability depends on provider support, required scopes, and plan access as distinct facts.

## Common issues

- `OPENPOST_MEDIA_URL` points at localhost or a private host.
- TikTok app lacks Content Posting API access or required scopes.
- The TikTok app's redirect URI does not exactly match OpenPost's callback URL.

## One posting mode only

OpenPost requests both posting scopes by default. Set `OPENPOST_DISABLE_TIKTOK_INBOX_UPLOAD=true` to stop requesting `video.upload` and offer only Direct Post, or `OPENPOST_DISABLE_TIKTOK_DIRECT_POST=true` to stop requesting `video.publish` and offer only Upload. Setting both is rejected at startup and when saving instance settings. The capability resolver lists only the enabled posting method, marks destinations saved with a disabled method as unavailable, publication validation reports `setting_option_unavailable`, and the adapter refuses the disabled method before calling TikTok. Reconnect accounts after changing the scopes.

## Without Display API approval

Apps without Display API approval can still connect and publish with `user.info.basic` and the scopes of the enabled posting modes (`video.publish`, `video.upload`). Set `OPENPOST_DISABLE_TIKTOK_DISPLAY_API=true` so OAuth requests only those scopes. OpenPost still reads the basic TikTok identity, including its display name and avatar; the username field, analytics, and public video ID reconciliation need Display API scopes. Without those scopes, analytics report the missing permissions and completed Direct Post videos keep the provider publish ID when OpenPost cannot reconcile a public video ID.
