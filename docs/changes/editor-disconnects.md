### Fixed

- Closing or reloading a tab no longer records a server error for the request it left behind, such as a Video Editor waiting for work from a connected agent. Real failures and server timeouts are still reported.
- Reloading an editor tab connected to an agent no longer fails the old page's disconnect request.
