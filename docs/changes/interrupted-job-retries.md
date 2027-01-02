### Fixed

- A job that keeps stopping its worker ends after a few starts, so other work can go on. Recurring jobs run again at their next time.
- A message or comment that stops the worker waits its turn again, so the ones after it still arrive.
