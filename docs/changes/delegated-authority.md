### Security

- OpenPost checks current access before accepting an upload or editor request. After upgrading, request fresh tickets for pending MCP uploads and reconnect open editors.
- Workflows and queued actions keep running after sign-out or access token expiry. They stop if the person or app loses the required access.
