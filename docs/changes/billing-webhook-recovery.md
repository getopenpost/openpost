### Fixed

- OpenPost checks Paddle again when a payment arrives before its subscription. If Paddle refuses the API key, the worker tells the operator how to recover and stops retrying that event.
