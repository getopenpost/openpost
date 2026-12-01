# Architecture decision records

Decisions that change how OpenPost is built, upgraded or released. [`ADR.md`](../../ADR.md) describes when an ADR is required, the lifecycle and the template.

| ADR                                                                | Title                                                                         | Status   |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------- | -------- |
| [0001](0001-record-architecture-decisions.md)                      | Record architecture decisions                                                 | Proposed |
| [0002](0002-separate-release-channels.md)                          | Separate edge, beta and stable release channels                               | Proposed |
| [0003](0003-gate-stable-on-an-upgrade-test.md)                     | Gate stable releases on an upgrade test from the previous stable              | Proposed |
| [0004](0004-automate-the-release-cadence.md)                       | Automate the release cadence and promotion to stable                          | Proposed |
| [0005](0005-introduce-breaking-changes-at-the-start-of-a-cycle.md) | Introduce breaking changes and destructive migrations at the start of a cycle | Proposed |

ADRs 0002 to 0005 build on each other. Suggested order: 0001, then 0002 and 0003 (each useful on its own), then 0004 and 0005, which need both.
