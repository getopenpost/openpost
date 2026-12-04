# @getopenpost/cli: rules for coding agents

Installs the `openpost` CLI and the `openpost-mcp` proxy. The npm package downloads the matching release binary and verifies its SHA-256 checksum. The npm commands are Node wrappers around that binary, so they need Node 20+ whenever they run. A release binary installed directly does not need Node.

## Install and auth

```sh
npm install -g @getopenpost/cli
openpost auth login https://app.openpo.st              # browser
openpost auth login https://app.openpo.st --device     # headless
printf '%s\n' "$OPENPOST_TOKEN" | openpost auth login https://app.openpo.st --with-token
openpost workspace list && openpost workspace use <name-or-id>
openpost account list
```

- Replace the origin for self-hosted instances. Credentials go in the OS keyring.
- Unattended: set `OPENPOST_INSTANCE`, `OPENPOST_WORKSPACE` (workspace ID), `OPENPOST_TOKEN`, and optionally `OPENPOST_PROFILE`. Flags `--profile`, `--instance`, `--workspace`, `--token` override per command.
- Use a token limited to one workspace, with an expiry. Never echo it or pass `--token` in a logged command.
- Connect social accounts in the web app. The CLI never collects network credentials.
- `openpost doctor` checks local setup; `openpost instance health` checks the instance.

## Draft, schedule, publish

Creating never publishes.

```sh
openpost post create --content "Text" --accounts x,linkedin   # IDs, slugs, or platform names
openpost post create --content-profile image_post --accounts linkedin \
  --content "Text" --media ./cover.png --media-alt "Alt text"
openpost thread create ./thread.md --accounts x               # parts split by a --- line
openpost post validate <post-id> --json
openpost post schedule <post-id> --at "Friday 10am"
openpost post publish-now <post-id>
```

- `--schedule` on a create command saves the draft, then schedules it. If scheduling fails, the error names the saved post: run `post schedule <post-id>` on it, not `post create` again.
- Check `openpost provider readiness --json` and `provider capabilities --provider <key> --json` before using a new network.

## Inspect and recover

```sh
openpost post view <post-id> --json
openpost post events <post-id> --json
openpost jobs list --json
openpost post retry <post-id> <account-id>
```

- `scheduled`, `publishing`, and a queued job are not final. Check each account's variant.
- Retry the failed account only. Publishing the post again can post twice to accounts that succeeded.

## Scripts

- `--json` gives machine-readable output in the API response shape. Table and prose output may change.
- Store the post ID in job output and check it before a rerun creates anything.
- Use RFC 3339 times or `--yes`, or a natural-language time waits for confirmation. `--file -` reads post text from stdin.
- `--yes` skips prompts. `post delete-variant` and `post delete-comment` need `--confirm`.
- The wrapper passes the binary's exit code through unchanged. The docs do not define specific exit codes.

## MCP proxy

`openpost-mcp` runs the same release's MCP proxy for agents and coding tools. See https://openpo.st/docs/mcp/index.md (HTML: https://openpo.st/docs/mcp).

## Read more

- Every command and flag: `openpost <command> --help`
- Index for agents: https://openpo.st/docs/llms.txt
- Markdown pages (append `.md`):
  - https://openpo.st/docs/automate/cli/index.md
  - https://openpo.st/docs/automate/cli/publishing.md
  - https://openpo.st/docs/automate/cli/inspect-and-recover.md
  - https://openpo.st/docs/automate/cli/scripts-and-ci.md
  - https://openpo.st/docs/automate/cli/reference.md
