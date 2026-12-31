### Fixed

- Deleting a destination that has already published or is currently publishing is now refused, and removing a thread part referenced by a published joined destination is refused without blocking removal of parts added later.
- Unsupported native poll options or invalid durations no longer leave partial poll settings or appended questions on a saved draft.
- New mentions cannot start or end with a space, while posts that already have such a mention still save and publish as before. Mentions reject control characters in provider keys, trimmed empty legacy mention ranges stay valid for delivery, and tracked links follow left-to-right URL detection on UTF-8 rune boundaries so embedded URLs inside another address are not rewritten.
- Workflow filter and sort steps support bracketed field paths such as `["a.b"]` and `[0]`, keep reading a field really named `[0]`, and condition equality normalizes `int`, `float64`, and `json.Number` values symmetrically while rejecting non-finite numbers.
