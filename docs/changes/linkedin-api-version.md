### Fixed

- LinkedIn posts, comments, analytics and imports no longer stop working when LinkedIn skips a monthly API version. OpenPost now falls back to the latest earlier version LinkedIn accepts. If you set `LINKEDIN_API_VERSION`, only that version is used.
