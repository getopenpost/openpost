### Added

- Post previews now show links, hashtags and mentions the way each network does. X shortens links like its t.co display, Mastodon and Pixelfed hide `https://` and shorten long links, Instagram and TikTok leave links as plain text, Threads links only its topic tag, and LinkedIn and Facebook leave a typed @name as text. The composer colours them the same way while you edit in the preview.
- Link cards in previews load the linked page's own title, description and image, as each network shows them when the post goes out. A title or description set on the variant still wins, and Telegram text posts now show their link preview.

### Fixed

- Bluesky link cards now go out with the page's title, description and image instead of a blank card. OpenPost reads the page and uploads its image as the card thumbnail, as the Bluesky app does, and still publishes the post when the page cannot be read.
