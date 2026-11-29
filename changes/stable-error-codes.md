### Changed

- REST errors are problem details with a stable `code`, such as `not_found`, `validation_failed`, `workspace_access_denied` or `workspace_role_required`. Upload, avatar and backup routes outside the typed API now answer with the same `application/problem+json` shape and keep their `error` member for older clients. Workspace access messages are the same on every route.
- MCP tool failures are now tool results with `isError: true`, a readable message and a JSON block that carries the same stable code, so assistants can explain and recover. JSON-RPC errors are reserved for malformed requests, unknown tools and arguments that do not match a tool's schema.
