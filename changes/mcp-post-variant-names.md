### Changed

- **Breaking:** the old MCP tool, prompt, and parameter names are removed and no longer accepted. Use the post and variant names:
  - `create_publication|list_publications|get_publication|update_publication` is now `create_post|list_posts|get_post|update_post`
  - `validate_publication|schedule_publication|cancel_publication|publish_publication_now|list_publication_events` is now `validate_post|schedule_post|cancel_post|publish_post_now|list_post_events`
  - `set_publication_renditions` is now `set_post_variants`
  - `reply_to_rendition|list_rendition_comments` is now `reply_to_variant|list_variant_comments`
  - prompt `adapt_platform_renditions` is now `adapt_post_variants`
  - parameters `publication_id`, `rendition_id`, and `renditions` are now `post_id`, `variant_id`, and `variants`
  - `list_inbox` and `mark_inbox_read` take `post_id` instead of `publication_id`
  - structured results use `post` and `posts` instead of `publication` and `publications`
  - the widget views `publication`, `publications`, and `renditions` are removed; use `post`, `posts`, and `variants`
- The unprefixed `search`, `query`, and `execute` tool names are removed; use `search_operations`, `query_operation`, and `execute_operation`.
