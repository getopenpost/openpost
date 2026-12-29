# Post to Publication migration

Use Publications for posts and Renditions for their destination variants. REST uses those model names under `/api/v1`. MCP calls them posts and variants.

## What changed

- The legacy Post HTTP routes and draft tools such as `create_draft`, `update_draft` and `schedule_draft` are retired. The browser redirects `/posts` to `/publications`.
- v7 backfilled legacy posts as Publications. When adopting a v7 PostgreSQL database, [migration 0020](../../apps/server/internal/database/schema/0020_converge_v7_schema.sql) checks that each old post points to a Publication and no `publish_post` job is pending or processing. It then drops the old tables, including `posts`, `post_destinations`, `post_media`, `post_variants` and `thread_drafts`.
- If that check fails, run v7.45.0 against the database and let it finish the backfill before retrying the upgrade. See [Upgrade to v8](https://openpo.st/docs/self-hosting/upgrade-to-v8).

## Field mapping

| Legacy Post field                       | Publication replacement                                       |
| --------------------------------------- | ------------------------------------------------------------- |
| `id`                                    | Use the Publication's `id` from `GET /publications/{id}`.     |
| `content`                               | `source_text` and the first segment `body`.                   |
| `thread_draft` or `/posts/thread` items | `creation_preset: "thread"` with one segment per thread item. |
| `social_account_ids`                    | One Rendition per destination `social_account_id`.            |
| `media_ids`                             | Segment or Rendition `media` entries.                         |
| Post variants                           | Publication Renditions.                                       |
| `scheduled_at`                          | Save the time on the draft before scheduling.                 |
| `random_delay_minutes`                  | Publication `random_delay_minutes`.                           |
| `status`                                | Publication lifecycle status plus each Rendition status.      |

## Route mapping

Save `scheduled_at` with the draft. Send its returned `revision` as `expected_revision` when scheduling. The schedule action does not accept a timestamp.

| Removed surface                | Replacement                                                                           |
| ------------------------------ | ------------------------------------------------------------------------------------- |
| `POST /posts`                  | `POST /publications`, then `POST /publications/{id}/schedule` when scheduling.        |
| `GET /posts`                   | `GET /publications`.                                                                  |
| `GET /posts/{id}`              | Use the migrated `publication_id`, then `GET /publications/{id}`.                     |
| `PATCH /posts/{id}`            | `PUT /publications/{id}` or schedule and cancel endpoints.                            |
| `DELETE /posts/{id}`           | `DELETE /publications/{id}` with `confirm=true` and `expected_revision` in the query. |
| `POST /posts/draft`            | `POST /publications`.                                                                 |
| `PUT /posts/{id}/draft`        | `PUT /publications/{id}`.                                                             |
| `/posts/{id}/variants`         | `GET /publications/{id}` and `PUT /publications/{id}/renditions`.                     |
| `GET /posts/schedule-overview` | `GET /publications` with `calendar_from` and `calendar_before`, then group by day.    |

## CLI and MCP

Use the Publication IDs returned by `openpost post create` and `openpost thread create` in scripts.

MCP tools include `create_post`, `list_posts`, `get_post`, `update_post`, `set_post_variants`, `reply_to_variant`, `validate_post`, `schedule_post`, `cancel_post`, `publish_post_now`, and `list_post_events`.
