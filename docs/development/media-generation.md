# Media generation

`services/mediageneration` makes videos, images and audio with a generation key. `ai.MediaProvider` owns provider I/O, `ai.StudioRouter` implements it, and the normal Media pipeline owns the finished files.

## Providers

The service, database, API, web app and MCP tools work with any provider. To add one:

1. Implement `ai.MediaProvider`. It lists its models in the shared format, prices, submits and reads jobs. `SubmitMedia` must start one job per request ID, however often it is called.
2. List it in `generationProviders` (`cmd/openpost/generation_providers.go`) with a permanent ID, a name and the page where people create keys.
3. For an optional server key, add a setting next to `OPENPOST_STUDIOROUTER_API_KEY`.

With more than one provider, the key dialog asks which one the key is for. A Workspace uses one provider at a time.

## Models describe themselves

The provider's model list names each model's modes, and each mode's inputs and options with their types, choices, ranges and defaults. The server caches that list for ten minutes and keeps the last one through an outage. The web form (`lib/media-generation/form.ts`) and the MCP tools are drawn from it, so a new model or setting needs no release.

Keep model names, limits and prices out of the code. The form sends only values someone changed, skips option types it does not know, and shows the provider's own message when a request is refused.

## Keys

A Workspace admin saves the key from a browser session. It is checked with the provider, encrypted, included in key rotation and never returned. A server key is optional and serves every Workspace without its own.

Each run stores its provider and whose key started it, and does not move between the server key and a Workspace key. A replaced Workspace key also serves the runs in progress, so use one from the same account or wait for them to finish. Each run also stores the cost the provider reported. Runs on the server key appear in the AI spend report, as unpriced when no cost is known; the instance does not pay for the others, so they stay out.

## Durable runs

Admission stores the request, authority and job in one transaction under a user- and Workspace-scoped idempotency key. The run ID is the provider's idempotency key, so a lost answer is asked for again without starting a second job. Jobs run in their own lane and wait between checks instead of holding a worker.

Input files are uploaded once and their links reused for twelve hours, so a price check and the request that follows send each file once. Results are downloaded through `netguard` without the key. Each result has a stable Media ID derived from its run and position, and failed saves retry for 24 hours.

## Image Editor

The Image Editor keeps its own requests, review and undo in `services/imagegeneration`. A request with `provider` set opens the generation key through `mediageneration.OpenImages`. Fill needs a mask and uses the built-in models.

## Assistant

The built-in Assistant makes media through the same API as the form (`lib/editor-agent/chat/generation.ts`). The price question lives in the open tab, outside the model's reach. See [the editing contract](../specs/editor-agent-mcp.md#built-in-assistant).

## Tests

`scripts/e2e-media-generation.ts` stands in for the provider with made-up models. The browser suite points the server at it with `OPENPOST_STUDIOROUTER_BASE_URL`.
