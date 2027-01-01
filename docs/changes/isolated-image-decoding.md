### Security

- OpenPost now decodes uploaded and fetched images once inside short-lived, memory- and CPU-bounded worker processes with per-caller and pool-wide limits, keeping large or malformed images from exhausting the web server or blocking other users while keeping temporary capacity errors retryable.
