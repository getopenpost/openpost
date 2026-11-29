### Fixed

- Server faults never show their internal cause (such as "sql: database is locked"). A busy database answers 503 with a retry hint, and sign-in limits say how long to wait.
