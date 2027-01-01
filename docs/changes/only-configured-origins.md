### Security

- A self-hosted server now accepts browser requests from other addresses only when you list them in `OPENPOST_EXTRA_CORS_ORIGINS`. Before, it also accepted a few addresses on `localhost`.
- Browsers are told never to store answers that can carry a new sign-in token or API key.
- The website, the guides and the UI library refuse to be shown inside other sites.
