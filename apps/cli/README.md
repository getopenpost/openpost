# OpenPost CLI

Command-line client for a running OpenPost instance.

## Build

From the repository root:

```sh
devenv shell -- bash -lc 'cd apps/cli && go build ./cmd/openpost'
```

The binary is written to `apps/cli/openpost`.

## Install

During development, install into your Go bin directory:

```sh
devenv shell -- bash -lc 'cd apps/cli && go install ./cmd/openpost'
devenv shell -- bash -lc 'cd apps/cli && go install ./cmd/openpost-mcp'
```

Add `$(go env GOPATH)/bin` to your `PATH` if it is not already there.

## Quickstart

Add an instance profile:

```sh
openpost instance add local http://localhost:8080
openpost instance use local
openpost instance health
```

Hosted profiles are not rewritten automatically. To move a profile that points
exactly to the former Hosted address, replace that named profile explicitly:

```sh
openpost instance add hosted https://app.openpo.st
openpost instance use hosted
openpost auth login https://app.openpo.st
```

Use your existing profile name in place of `hosted`. Self-hosted profiles are
unchanged.

Log in with the browser device flow:

```sh
openpost auth login http://localhost:8080
```

For headless shells, print the verification URL and code without opening a browser:

```sh
openpost auth login http://localhost:8080 --device
```

For automation, pass an existing API token through stdin:

```sh
printf '%s\n' "$OPENPOST_TOKEN" | openpost auth login http://localhost:8080 --with-token
```

Log out and end the token. Without `--revoke`, the command only deletes the
token from this computer:

```sh
openpost auth logout --revoke
```

Select a workspace:

```sh
openpost workspace list
openpost workspace use personal
```

## Account and media commands

List, rename, and disconnect connected social accounts:

```sh
openpost account list
openpost account list --platform x
openpost account rename x --slug main-x
openpost account disconnect <account-id> --yes
```

New accounts are connected in the OpenPost web UI at `<instance>/settings?tab=accounts`.
The CLI does not have a `connect` subcommand by design: provider credentials
live on the server, and the web UI is the only place to authorize a new social
account. Running `account list` against a workspace with no accounts prints
the instance's account settings URL so the path is discoverable.

Upload and list workspace media:

```sh
openpost media upload ./image.png --alt "Product screenshot"
openpost media list --limit 25
```

`openpost post view <id>` includes destination-specific variants. Replace source
attachments with repeatable or comma-separated `--media` values on `post update`,
or use `--media ''` to clear them.

## Account targeting

Use `account list` to see account IDs, slugs, and platform selectors. Pass
`--accounts` when a post or thread should have destinations. If
`--accounts` is omitted, the item is created as a draft with no destinations.

When a request fails with `--json`, OpenPost writes the API problem to stderr
and exits with a nonzero status. Check `code` and `status`, then use `detail`
and any field errors in `errors` to correct the request.

## Filter and page through results

`post list`, `jobs list` and `media list` return arrays with `--json`. Use
`--page` to get a JSON object with `items`, `limit`, `has_more` and the
available continuation values. These commands default to 50 items and accept
up to 200 per page.

```sh
openpost post list --platform threads --search launch --page
openpost post list --calendar-order --activity-bucket scheduled --page
openpost jobs list --category publishing --run-from 2026-07-01T00:00:00Z --page
openpost media list --type image --filter favorites --sort newest --page
openpost inbox list --search launch --follow-up-only
```

Keep the same filters on each request. Pass `next_cursor` to `--cursor` for posts
and jobs, or `next_offset` to `--offset` for media and calendar views. Stop when
`has_more` is false. Jobs report `total` only on requests without a cursor.
Inbox already returns a JSON page. It accepts up to 100 items and omits
`next_cursor` when there are no more results.

Use `--calendar-from` and `--calendar-before` together for a date range. Calendar
views list dated posts earliest first and cannot use creation time filters.
Post and job timestamps use RFC3339 with an inclusive start and exclusive end.
Media dates use YYYY-MM-DD and include both days in UTC.

## Check publishing requirements

Inspect the provider's rules and notices, then use a setting's `options_source`
to search choices for a connected account. This example uses a YouTube account
with the slug `main-youtube`.

```sh
openpost provider list --workspace Production --json
openpost provider capabilities --provider youtube --json
openpost account publishing-options main-youtube youtube_playlists --search launch
```

To check a proposed post without saving it, pass the JSON body for
`POST /api/v1/capabilities/resolve`. Replace `account-id` with an ID from
`openpost account list` in the active workspace.

```sh
openpost provider resolve --file - <<'JSON'
{"account_ids":["account-id"],"segments":[{"id":"first","content":"Launch notes"}]}
JSON
```

Check each account's formats, readiness and issues. Option searches and
resolution may contact the provider. For a saved post, run
`openpost post validate <post-id> --json` and check `valid` and `issues`.

## Posting

Create a draft:

```sh
openpost post create --content "Hello from OpenPost" --accounts x --workspace personal
openpost post create --content "Draft without destinations yet"
```

Schedule a post with natural language or RFC3339:

```sh
openpost post create --content "Launch note" --accounts x,linkedin --schedule "tomorrow 2pm"
openpost post create --content "Launch note" --accounts x --schedule 2026-06-20T14:00:00Z
```

Use the next available posting slot from the workspace schedule:

```sh
openpost post create --content "Launch note" --accounts x --schedule next-slot
openpost thread create ./thread.md --accounts x,linkedin --schedule next-slot
```

List and inspect posts:

```sh
openpost post list --status scheduled --limit 20
openpost post view <post-id>
```

Create a thread from markdown segments separated by `---` lines:

```sh
openpost thread create ./thread.md --accounts x --schedule "next monday 9am"
```

## Rich posts

Use `post create` with `--content-profile` for platform-specific post types and media workflows:

```sh
openpost post create --content-profile link_share --accounts linkedin --url https://openpo.st --content "Launch notes"
openpost post create --content-profile short_video --accounts youtube,tiktok --video-title "Short title" --video-description "YouTube description" --caption "TikTok caption" --media ./short.mp4
openpost post create --content-profile long_video --accounts youtube --video-title "Full walkthrough" --video-description "Long-form description" --privacy private --media ./walkthrough.mp4 --schedule next-slot
openpost post schedule post_123 --at "tomorrow 9am"
```

Continue the same post lifecycle without dropping to raw HTTP:

```sh
openpost post update post_123 --title "Final launch" --schedule "Friday 10am"
openpost post variants post_123 --file ./variants.json
openpost post reply variant_123 --body "Follow-up" --at "tomorrow 9am"
openpost post comments variant_123
openpost post reply-comment '<opaque-comment-id>' --body "Thanks!"
openpost post hide-comment '<opaque-comment-id>'
openpost post delete-comment '<opaque-comment-id>' --confirm
```

## Billing

Inspect or start hosted billing flows for the active workspace:

```sh
openpost billing status
openpost billing checkout founder
openpost billing portal
```

Useful diagnostics:

```sh
openpost auth status
openpost doctor
openpost instance diagnostics --deployment docker-compose --provider youtube --logs-file ./openpost.log --json
openpost completion bash
openpost --version
```

## MCP stdio proxy

`openpost-mcp` lets desktop MCP clients talk to the same authenticated remote
`/mcp` endpoint using the active CLI profile and token. Configure an instance
and log in with `openpost` first, then point the MCP client at:

```sh
curl -fsSL https://raw.githubusercontent.com/getopenpost/openpost/main/scripts/install-cli.sh | sh -s -- --with-mcp
openpost auth login https://your-openpost-host.example
openpost-mcp --profile local
```

You can also pass `--instance` and `--token` directly for automation.

The proxy writes standard newline-delimited MCP JSON on stdout, accepts the same
format on stdin, and keeps legacy `Content-Length` framing for older desktop
clients. It also forwards the protocol version negotiated during initialization
to the remote Streamable HTTP endpoint.
