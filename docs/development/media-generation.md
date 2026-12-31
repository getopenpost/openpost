# Media generation

`services/mediageneration` makes videos, images and audio with a key each Workspace brings. `ai.MediaProvider` owns provider I/O, `ai.StudioRouter` implements it, and the normal Media pipeline owns the finished files.

## Models describe themselves

The provider's model list names each model's modes, and each mode's inputs and options with their types, choices, ranges and defaults. The server caches that list for ten minutes and keeps the last one through an outage. The web form (`lib/media-generation/form.ts`) and the MCP tools are drawn from it, so a new model or setting needs no release.

Keep model names, limits and prices out of the code. The form sends only values someone changed, skips option types it does not know, and shows the provider's own message when a request is refused.

## Keys

A Workspace admin saves the key from a browser session. It is checked with the provider, encrypted, included in key rotation and never returned. The instance does not pay for these requests, so they stay out of the AI spend report; each run stores what the provider charged.

## Durable runs

Admission stores the request, authority and job in one transaction under a user- and Workspace-scoped idempotency key. The run ID is the provider's idempotency key, so a lost answer is asked for again without starting a second job. Jobs run in their own lane and wait between checks instead of holding a worker.

Input files are uploaded once and their links reused for twelve hours, so a price check and the request that follows send each file once. Results are downloaded through `netguard` without the key. Each result has a stable Media ID derived from its run and position, and failed saves retry for 24 hours.

## Image Editor

The Image Editor keeps its own requests, review and undo in `services/imagegeneration`. A request with `provider` set opens the Workspace key through `mediageneration.WorkspaceImages`. Fill needs a mask and uses the built-in models.

## Assistant

The built-in Assistant makes media through the same API as the form (`lib/editor-agent/chat/generation.ts`). The price question lives in the open tab, outside the model's reach. See [the editing contract](../specs/editor-agent-mcp.md#built-in-assistant).

## Tests

`scripts/e2e-media-generation.ts` stands in for the provider with made-up models. The browser suite points the server at it with `OPENPOST_STUDIOROUTER_BASE_URL`.
