### Fixed

- Posts approved by a client can be scheduled and published again. On PostgreSQL every approval was treated as stale.
- External application tokens can reach Workspaces again. Their authorization query failed on PostgreSQL, including on Hosted v7.
- The Organization theme library lists themes again instead of reporting the theme service as unavailable.
- Repeating an identical screenshot template export reuses the existing media instead of reporting a different recipe.
- Analytics syncs back off again when metrics have not changed, so unchanged accounts and posts call providers less often.
- Comments with attachments are no longer marked edited on every sync, and workflow runs of the published definition record the published revision.
- Times returned by the API are in UTC even when the server's local time zone is not UTC.
