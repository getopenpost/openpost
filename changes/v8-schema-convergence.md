### Changed

- Upgrading a PostgreSQL database that v7 has migrated since early releases now brings its schema to exactly the shape of a new v8 install: column types, defaults, NOT NULL, checks, indexes and triggers are aligned, and the retired v7 Post tables (`posts`, `post_destinations`, `post_variants`, `post_media`, `post_media_deliveries`, `thread_drafts`) and v7's `schema_migrations` are dropped. The upgrade stops, without changing anything, if a legacy Post has no Publication, a `publish_post` job is still pending, or the database has tables, columns, functions or types that OpenPost does not know; the message names them.

### Fixed

- The MCP `list_media` tool's `used` and `unused` filters failed on every database without the retired `post_media` table. They now match the Media Library's definition of used media.
