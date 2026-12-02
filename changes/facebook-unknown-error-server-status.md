### Fixed

- Facebook, Threads and Instagram publishing errors with HTTP 5xx or 408 and Graph code 1 ("An unknown error occurred") are no longer treated as safe-to-retry rejections. OpenPost blocks retry for the unconfirmed delivery and either checks its status or asks for manual review. Client errors (other 4xx) with code 1 are still reported as rejected.
- Instagram no longer repeats an unconfirmed Story publish, or any Instagram publish that gets a media-not-ready code with HTTP 5xx or 408. Stories now also recover when a later publish attempt is rate-limited with a confirmed client error.
