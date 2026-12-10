### Changed

- Pages that load many panels at once respond faster: database connections opened for a burst of requests now stay open for the next one instead of being closed and reopened.
- Connected accounts load faster in workspaces with many accounts: their feature settings are read in one query instead of several per account.
- API responses of 1 KiB or more are gzip-compressed for clients that accept it, so post lists and calendars download several times faster on slow or distant connections.
- Signed-in requests no longer write to the database on every call; session activity is recorded at five-minute resolution.
- The Video Editor's local AI features (transcription, voice, music, upscaling) download their WebAssembly runtimes Brotli-compressed, about six times smaller than before.
