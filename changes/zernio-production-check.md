### Fixed

- Required confirmation checkboxes, such as TikTok's preview and consent boxes, now say `Confirm "I previewed this post"` instead of the ungrammatical "I previewed this post is required".
- `openpost post create` no longer sends TikTok's direct-connection posting method and Only me audience to Zernio TikTok accounts. Zernio has no posting-method choice and offers audiences per creator and media type, so the CLI now sends only the audience you pass with `--tiktok-privacy`.
