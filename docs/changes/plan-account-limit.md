### Fixed

- Connecting one account more than your plan has now says so and offers a larger plan. It said you had no access. The API answers 402 with the code `social_account_limit`.
- When OpenPost itself fails to save a connection, it says so and reports it, instead of answering that the connection is not allowed.
- During a database outage, OpenPost no longer says that your post or account does not exist.
