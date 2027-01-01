### Security

- Single sign-on refuses an identity provider when an endpoint it needs is missing from the discovery document or is not HTTPS, and the server log names that endpoint. A logout address that is not HTTPS is ignored, and signing out of OpenPost still works. HTTP still works for providers set by the operator of the server.
