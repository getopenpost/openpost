### Fixed

- The SDK no longer calls a full plan or another service's refusal a network error that is worth retrying. A plan limit is `forbidden`, a refusal is `operation_failed`, and only an outage of the other service says to try again later.
