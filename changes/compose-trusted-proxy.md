### Fixed

- The Coolify, Dokploy, Portainer and Dockge Compose files now pass `OPENPOST_TRUSTED_PROXY_CIDRS` through, so an instance behind a container proxy can trust it without editing the file. Set the variable to the proxy's address; without it, browser writes behind an HTTPS proxy are rejected with `cross-site session request rejected`.
