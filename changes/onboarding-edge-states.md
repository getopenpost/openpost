### Fixed

- Server faults never show their internal cause (such as "sql: database is locked"). A busy database answers 503 with a retry hint, and sign-in limits say how long to wait.
- Accepting a workspace invitation twice, for example after a page reload, no longer reports that the invitation cannot be accepted.
