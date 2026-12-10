### Changed

- Pages that load many panels at once respond faster: database connections opened for a burst of requests now stay open for the next one instead of being closed and reopened.
- Signed-in requests no longer write to the database on every call; session activity is recorded at five-minute resolution.
