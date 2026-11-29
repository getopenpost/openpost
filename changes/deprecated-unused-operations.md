### Deprecated

- `POST /publication-builds/{id}/commit` is deprecated. Commit the alternative you chose with `POST /publication-builds/{id}/options/{option_id}/commit`.
- `GET /diagnostics/config` is deprecated. Read `GET /diagnostics/public-config`, which returns the same switch without a token.
- Both keep working for at least 90 days and two stable releases. See [Move off deprecated operations](https://openpo.st/docs/automate/api/reliability#move-off-deprecated-operations).
