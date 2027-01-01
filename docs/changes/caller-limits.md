### Security

- Request limits now count each visitor separately on every route, including stock media search. One visitor can no longer use up the searches of everyone else, and OpenPost stops before it reaches the limit of your stock photo key.
- Self-hosted instances behind a reverse proxy should list it in `OPENPOST_TRUSTED_PROXY_CIDRS`, because without it all visitors share the proxy's address.
