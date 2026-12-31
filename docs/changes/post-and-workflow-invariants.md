### Fixed

- Deleting a destination that has already published or is currently publishing is now refused, and removing a thread part used by a published joined destination is refused.
- Unsupported native poll options or invalid durations no longer leave partial poll settings or appended questions on a saved draft.
- Mentions reject leading or trailing whitespace and control characters in provider keys, trimmed empty legacy mention ranges stay valid for delivery, and tracked links only match standalone URLs on UTF-8 rune boundaries instead of rewriting inside adjacent words or paths.
- Workflow filter and sort steps support bracketed field paths such as `["a.b"]` and `[0]`, condition equality normalizes numeric types symmetrically while rejecting non-finite numbers, and malformed bracket references are rejected instead of accepted as legacy dot paths.
