### Changed

- When the AI service refuses the server's key, credit or model, writers read that AI help is not working right now instead of advice about keys and models they cannot change.

### Fixed

- The server log now says when the AI provider, mail service, file storage, Paddle or Zernio refuses the server's own account, or its X API credits are used up, what stops working and what to check.
- A prompt declined by the AI service's moderation now asks for a different wording instead of blaming the AI key.
