### Fixed

- A Facebook post with a link is no longer sent again without the link after an HTTP 5xx, 408 or 429 response. The text-only fallback still runs when Facebook explicitly rejects the link.
