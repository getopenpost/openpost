---
description: Configure Meta OAuth and publish images, carousels, Stories, and Reels to an Instagram professional account.
---

# Instagram

This page is for operators configuring Instagram and users connecting a professional account.

Instagram supports Business and Creator accounts through either direct Instagram Login or Facebook Login. Direct Instagram Login does not require a Facebook Page. Page-linked Facebook Login discovers the professional account through a Page and stores its Page access token. Unified Login requires a Facebook Login for Business configuration that issues **System-user access tokens**. OpenPost discovers the accounts shared from a business portfolio through `/me/assigned_instagram_accounts` and retains that token; no Facebook Page is required. A `config_id` whose configuration issues **User access tokens** still uses Page-linked discovery and requires a linked Page.

## Requirements

- Meta developer app configured for the selected login method
- Instagram Business or Creator account. Only the Page-linked Facebook Login flow requires a linked Facebook Page.
- OAuth redirect URL:

```text
https://your-domain.com/api/v1/accounts/instagram/callback
```

- Facebook Login permissions:
  - `business_management`
  - `instagram_basic`
  - `instagram_content_publish`
  - `instagram_manage_comments`
  - `instagram_manage_messages`
  - `instagram_manage_insights`
  - `pages_show_list`
  - `pages_read_engagement`
  - `pages_read_user_content`
  - `pages_manage_metadata`
- Public `OPENPOST_MEDIA_URL` or S3/R2 public media URL for image and Reel video posts

Direct Instagram Login uses `instagram_business_basic`, `instagram_business_content_publish`, `instagram_business_manage_comments`, `instagram_business_manage_messages`, and `instagram_business_manage_insights`. Configure its independent Instagram credentials with `connection_mode: "instagram_login"`. See the [Instagram setup guide](https://openpo.st/docs/self-hosting/integrations/instagram) for both methods.

## Configuration

Configure Instagram through the provider app registry. For bootstrap/self-hosting, use `OPENPOST_PROVIDER_APPS`:

```json
[
  {
    "provider": "instagram",
    "client_id": "your-meta-app-id",
    "client_secret": "your-meta-app-secret"
  }
]
```

If `redirect_uri` is omitted, OpenPost derives it from `OPENPOST_APP_URL`.

## Current Scope

- Connects an Instagram Business or Creator account directly, through Unified Login, or through a linked Facebook Page.
- Publishes a single image URL with a caption.
- Publishes a single video URL as a Reel.
- Lets you choose a Reel cover frame or upload a separate cover image from destination settings.
- Publishes 2-10 media items as a carousel when multiple compatible media items are attached.
- Publishes Stories and lists, replies to, hides, and deletes eligible comments when Comments and replies is enabled for that account.
- Supports inbox collection for Direct messages when enabled and replies within Meta's reply window. Direct messages and Comments and replies are separate per-account choices that start off.
- Grow is not available for Instagram.
- Supports scheduling and platform variants through the normal OpenPost post flow.

Direct messages, Comments and replies, and Analytics are optional and per connected account. Disabling a feature stops future provider reads and writes without deleting history or revoking provider authorization. Availability depends on provider support, required scopes, and plan access as distinct facts.

## Current Limits

<!-- provider-limits:start -->

| Format               |    Caption limit |
| -------------------- | ---------------: |
| Feed, carousel, Reel | 2,200 characters |
| Story                |       No caption |

Caption limits come from the capability catalogue. Meta documents publishing in the [Content Publishing guide](https://developers.facebook.com/documentation/instagram-platform/content-publishing) (verified there 17 October 2026). Alt text on image posts is limited to 1,000 characters, per Meta's [IG User Media reference](https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-user/media) (verified 31 October 2026).
<!-- provider-limits:end -->

- No text-only Instagram posts.
- Media URLs must be public HTTPS URLs.
- Page-linked Facebook Login discovers accounts through Pages returned by the authenticated Meta user. Unified Login discovers the professional accounts shared from the selected business portfolio. Direct Instagram Login uses the professional account returned by Instagram.
- Live-account verification is still recommended before relying on production Instagram publishing.

## Analytics

Analytics is an optional feature per connected Instagram account. It starts off for a new account. Enable it after connection or in Account details. OpenPost collects account followers and media count plus post likes, comments, and the views, reach, saves, and shares that Meta returns for the media type when enabled. Analytics requires `instagram_manage_insights` for Facebook Login or `instagram_business_manage_insights` for direct Instagram Login. Reconnect after adding or approving the relevant permission. Disabling Analytics stops future Instagram analytics collection without deleting stored metrics or revoking authorization.

## Troubleshooting

- `facebook account has no connected instagram business accounts` usually means the Meta user has no eligible Pages with connected Instagram professional accounts, lacks full control of the Page, or the app lacks the required scopes. Business Portfolio Pages require `business_management` for discovery. To use Unified Login without a Facebook Page, first confirm that the Facebook Login for Business configuration issues **System-user access tokens**, then reconnect and share the professional Instagram account from its owning business portfolio. Reconnecting with an unchanged user-token configuration still requires a linked Page.
- Media publish failures usually mean the media URL is not public HTTPS or Meta cannot fetch it.
- Permission errors may require Meta app review for the permissions of the selected login method. Page permissions apply only to Facebook Login.
- Graph error `100/33` means Meta cannot access an object or perform the requested operation. It does not prove that a Page or post was deleted. Check Instagram before retrying a failed or uncertain delivery. If the post is live, do not publish it again.
- A `100/33` response from the final publish request keeps the saved container pending for status reconciliation. OpenPost confirms publication from the container status without sending another publish request. An unreadable container remains unresolved rather than being guessed as published.
- Direct messages require their own per-account opt-in and the message-management permission for the selected login method. A person must message the professional account first. The `/inbox/changes` endpoint reads stored inbox updates; its server errors are separate from provider collection failures.
