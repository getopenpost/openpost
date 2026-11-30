### Fixed

- The bundled PostgreSQL starts when `/data` is a host folder that cannot hold Unix sockets, such as a Docker Desktop bind mount on macOS. v8.0.2 placed its socket in `/data/postgres`, so on such folders the container stopped at start-up. The socket now lives in a private temporary folder inside the container.
