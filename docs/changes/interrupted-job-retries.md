### Security

- OpenPost now limits retries when workers repeatedly stop during the same job. Recurring jobs resume on their next schedule so other work can continue.
- A message or comment that stops the worker now waits its turn again, so the ones after it still arrive.
