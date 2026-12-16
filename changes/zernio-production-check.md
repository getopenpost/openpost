### Fixed

- Required confirmation checkboxes, such as TikTok's preview and consent boxes, now say `Confirm "I previewed this post"` instead of the ungrammatical "I previewed this post is required".
- `openpost post create` no longer sends TikTok's direct-connection posting method and Only me audience to Zernio TikTok accounts. Zernio has no posting-method choice and offers audiences per creator and media type, so the CLI now sends only the audience you pass with `--tiktok-privacy`.
- Instagram direct messages through Zernio sync again. Some conversation times use an offset without a colon (`+0000`), and OpenPost rejected the whole page.
- Analytics still waiting for the provider's first measurement now say so, instead of reporting a failed collection.

### Changed

- Zernio Pinterest accounts now pick a board from a list in the composer instead of typing its numeric ID. The API still takes the numeric `board_id`.
