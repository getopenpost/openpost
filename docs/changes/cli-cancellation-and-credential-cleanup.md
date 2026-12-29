### Fixed

- Pressing Ctrl+C or sending SIGTERM now cancels CLI commands, including long editor export downloads, and cleans up partial staging files.
- Saving the CLI configuration writes through a temporary file and atomic rename instead of truncating the existing file in place.
- `openpost auth logout` and `openpost instance remove` clear both keyring and file credentials even if one store fails, and `openpost auth status` uses the same token lookup order as authenticated commands.
- CLI commands bound HTTP error reads, keep `--json` stdout strictly parseable, handle piped stdin reliably, paginate editor lists cleanly, and preserve exit codes across concurrent uploads.
