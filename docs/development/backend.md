# Backend

The backend uses Echo for HTTP handling, Huma for OpenAPI generation, and Bun ORM for database access. PostgreSQL is the only supported database; set `OPENPOST_DATABASE_URL`.

This page is for contributors changing server code, storage behavior, or HTTP boundaries.

## Layering

- Handlers
- Services
- Database/models

## Expectations

- Platform logic must stay inside `internal/platform/`
- Prefer Bun ORM over raw SQL for normal queries
- Use dependency injection patterns from `main.go`
