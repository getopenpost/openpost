### Fixed

- Scheduling no longer fails when a random posting delay could move the post into the past. The next open slot skips such times, and a composer left open moves a draft whose time went stale to the next open slot with a notice instead of scheduling it at a time the button did not show.
