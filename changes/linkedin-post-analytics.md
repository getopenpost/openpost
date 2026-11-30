### Fixed

- LinkedIn posts from personal profiles now collect impressions, members reached, reactions, comments, reposts, saves and link clicks. Every request named the post in a form LinkedIn rejects, so these posts showed no analytics and only follower counts appeared.
- Analytics syncs that fail with a provider error now record the HTTP status when the provider gives no error code, and the worker logs the failure.
