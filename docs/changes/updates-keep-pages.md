### Fixed

- An update no longer interrupts someone who already has OpenPost open. Pages opened before the update keep loading the rest of their code, so signing up, checking out and editing continue as normal. When self-hosting, set `OPENPOST_RECENT_PAGES_PATH` to a persistent directory to turn this on.
- Leaving a page while it is still loading no longer counts as a server error in reports.
