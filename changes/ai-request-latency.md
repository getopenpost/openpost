### Changed

- Post directions and idea discovery now run in the background and keep working when they take longer than a minute or two. Leaving the screen cancels them.
- The editor assistant shows each completed step while it works instead of waiting for the whole turn.
- `POST /publication-builds/angles` and `POST /publication-opportunities/discover` now return `202` with a run to poll at `GET /publication-builds/angles/{id}` and `GET /publication-opportunities/discover/{id}`, and accept an optional `Idempotency-Key`. Each run can be cancelled with `POST .../{id}/cancel`.
- `POST /editor-agent/assistant` now streams `application/x-ndjson` events (`started`, `heartbeat`, `step`, then `done` or `error`).

### Fixed

- AI meme suggestions now stop after 80 seconds with a clear timeout, instead of failing at the proxy.
