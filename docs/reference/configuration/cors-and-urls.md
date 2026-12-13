# CORS And URLs

This page is for operators configuring public URLs and allowed browser origins.

These settings solve many deployment problems when they are set correctly.

## `OPENPOST_APP_URL`

The public URL users visit in the browser. This is also part of the default CORS allowlist.

## `OPENPOST_EXTRA_CORS_ORIGINS`

Extra origins to allow, as a comma-separated list. Use this if you have alternate domains, admin origins, or a separate dev frontend.

Self-hosted mode also allows local browser development origins by default.
Cloud mode is stricter: it allows `OPENPOST_APP_URL` and explicit extra origins
only, and rejects wildcard `*` origins at startup. The native Expo app calls the
HTTP API directly and does not need a browser CORS origin.

## `OPENPOST_MEDIA_URL`

The public base URL for uploaded media. Threads, Facebook, Instagram, and some TikTok posts need it. The default `/media` path is resolved against `OPENPOST_PUBLIC_URL`, then `OPENPOST_APP_URL`. Override it with an absolute URL when media is served from a separate public origin.

## `OPENPOST_UPLOAD_URL`

The origin that receives files uploaded through the MCP file picker. It defaults to `OPENPOST_PUBLIC_URL`. When the app sits behind a CDN that caps request bodies (Cloudflare allows 100 MB on its Free and Pro plans), point this at a hostname that reaches the server directly, and serve only `PUT /mcp/media-upload` there. Each upload carries a one-use ticket, so the endpoint needs no session cookie.

## Provider callback URLs

These are configured in the provider developer portals and should point back to your public OpenPost domain. They are separate from browser CORS settings.

## Common mistakes

- `OPENPOST_APP_URL` still points at localhost in production
- Hosted/cloud mode relies on implicit localhost CORS origins instead of explicit `OPENPOST_EXTRA_CORS_ORIGINS`
- `OPENPOST_EXTRA_CORS_ORIGINS` contains `*` while credentials are enabled
- `OPENPOST_MEDIA_URL` points at an internal hostname that a social network cannot open
- Provider callback URLs still use the local development domain
- Reverse proxy serves a different hostname than the one configured in OAuth apps

## Tracked links

Leave these settings empty to keep short hosts disabled. Set the same values on web and worker processes. Configure the normal app, upload and media URLs first. When short hosts are enabled, only those configured application hosts and loopback names reach the app.

| Variable                                  | Purpose                                                                                                                                                                |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OPENPOST_LINK_SHARED_HOST`               | Dedicated hostname for generated addresses, such as `go.example.net`. Omit the scheme, port and path.                                                                  |
| `OPENPOST_LINK_CNAME`                     | DNS target for customer subdomains, such as `links.example.net`. Leave empty to disable new branded domains.                                                           |
| `OPENPOST_LINK_COUNTRY_DB`                | Optional path on the web server to a local MaxMind-compatible country database. Install updates and restart the web process to reload. Without it, country is unknown. |
| `OPENPOST_LINK_STOP_SHARED_ISSUANCE=true` | Stop creating shared addresses while continuing to resolve existing ones. Keep the shared hostname configured.                                                         |

Use an independent domain for shared links. Terminate HTTPS at the ingress and send requests to the same Go web service with their original Host. Disable redirect caching, query logging and response rewriting there. Trust only the proxy networks you control. Route the full host, including `/.well-known/openpost-link/`. Keep app sessions scoped to the app host. Check that the short host returns 404 for `/api/v1` and that the app is still reachable at its configured origin.

For a branded domain, open **Analytics → Links → Link domains** as a workspace administrator. Add a subdomain. Copy the supplied TXT value to `_openpost.<subdomain>` and point the subdomain at the CNAME target. Configure a certificate and route for the exact hostname at your ingress. OpenPost checks TXT ownership, CNAME routing and a challenge over HTTPS. Certificate provisioning and renewal are the operator's responsibility. Keep the records in place. The worker rechecks active claims, retries failed checks and returns the domain to pending after 36 hours without a successful verification. Correct the records or certificate and verify again. Disabling a domain stops its redirects immediately.

A default affects new links only. A paused or expired link returns 410. Archiving leaves redirects running. An address remains reserved even after its workspace is removed. Before changing DNS, export the library, check scheduled posts and arrange redirects for distributed URLs. Monitor abuse reports and apply traffic limits at the ingress before enabling a public shared domain.

The existing worker processes click events about every 15 seconds. Reports exclude recognized automation and count eligible requests, including repeat visits. Referrers can be missing and browser and device labels are estimates. Country uses the client address in memory. The event table stores only coarse dimensions and link identifiers. Operator-managed proxy logs and backups have separate retention. Detailed reports cover up to 30 days and daily totals up to 365 days. A failed analytics write leaves the redirect working. Investigate dropped-write warnings and the age of the oldest row in `tracked_link_events` if reports fall behind.
