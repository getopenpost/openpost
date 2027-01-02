### Changed

- When a social network, Zernio, the AI service or the mail service cannot help, OpenPost says which one, what it could not do and what to do next. The API answers `424` with a stable code instead of `500`, `502` or `503`, and `501` for features the server does not have.

### Fixed

- Removing a connection works even when the network does not answer.
- A missing media file is reported as missing instead of as a server error, and a new profile photo that cannot be loaded no longer stops a profile refresh.
- Scheduling past a plan's limit says so instead of reporting an outage.
