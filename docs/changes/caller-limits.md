### Security

- Request limits now count each visitor separately on every route, including stock media search. One visitor can no longer use up the searches of everyone else, and OpenPost stops before it reaches the limit of your stock photo key.
- Self-hosted instances behind a reverse proxy should list it in `OPENPOST_TRUSTED_PROXY_CIDRS`, because without it all visitors share the proxy's address.
- Stock media search now assumes the smallest limit each site publishes: 50 requests an hour for Unsplash, 200 an hour and 20,000 a month for Pexels. If a site allows your key more, enter the number under **Features** in the instance settings, or set `OPENPOST_UNSPLASH_REQUESTS_PER_HOUR`, `OPENPOST_PEXELS_REQUESTS_PER_HOUR` or `OPENPOST_PEXELS_REQUESTS_PER_MONTH`.
