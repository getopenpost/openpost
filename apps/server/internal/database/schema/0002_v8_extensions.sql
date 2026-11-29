-- Extensions v8 relies on. All ship with PostgreSQL contrib and are trusted,
-- so the database owner can create them without superuser rights.
CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS unaccent;
