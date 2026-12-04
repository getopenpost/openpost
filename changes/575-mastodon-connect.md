### Fixed

- Connecting a Mastodon or Pixelfed account through dynamic registration no longer fails with "provider operation is not ready: needs_configuration" after you paste the authorization code. Instances typed without `https://`, in another letter case, or registered by another server process now pass the same readiness check that the Accounts page shows.
- When a provider connection is blocked by readiness, the server now logs a warning with the provider, the instance, the readiness state and its blockers.
