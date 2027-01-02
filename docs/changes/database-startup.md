### Fixed

- OpenPost waits up to a minute for PostgreSQL to start. If startup still fails, the log explains what to check and repeated restarts send at most one diagnostic report per cause each day.
