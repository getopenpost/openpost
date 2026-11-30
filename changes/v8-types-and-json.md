### Changed

- Every stored timestamp is now `timestamptz`, and JSON documents (job payloads, publication and rendition settings, workflow runs, video projects, analytics metrics and others) are stored as `jsonb`. The upgrade converts existing data in place; empty values become the column's empty JSON value and escaped NUL characters are removed. If a stored value is not valid JSON, the upgrade stops and names the table, column and rows to repair.
- JSON read back through the API in string fields (for example `repost_override_json`) uses PostgreSQL's normalized formatting: keys may be reordered and spacing changes. The values are unchanged.
- Workflow step results and Video Editor documents drop NUL characters before they are stored.
