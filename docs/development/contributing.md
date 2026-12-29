# Contributing

Start with [development setup](setup.md), then run the [checks for your change](testing.md). Use `bun run preflight` for a broad check and `bun run verify` when a high-risk change needs local production builds.

## Project rules

- Use [Conventional Commits](https://www.conventionalcommits.org/). Release versions follow the commit impact described in [Releases and Versioning](releases.md).
- Keep provider API behavior in `apps/server/internal/platform/` and preserve the shared adapter contract.
- Regenerate OpenAPI, TypeScript, CLI, and translation artifacts from their sources instead of editing generated files.
- Preserve the static SvelteKit build embedded in the Go binary.
- Document notable behavior, configuration, compatibility, migration and operator changes in a [changelog fragment](../changes/README.md). Release notes combine fragments with `Unreleased` in `CHANGELOG.md`.
- Use the shared `@openpost/ui` form primitives in both the app and marketing site. `bun run check -- ui-consistency` rejects visible native form controls outside the shared implementations.
- Never commit credentials, provider tokens, local dotenv files, or production data.

Repository-specific architecture and agent guidance live in [`AGENTS.md`](https://github.com/getopenpost/openpost/blob/main/AGENTS.md). The [contributor guide](https://github.com/getopenpost/openpost/blob/main/.github/CONTRIBUTING.md) contains the short setup and pull-request checklist.

## Public source and artifact contract

Marketing pages and maintained documentation are the canonical sources for public content. Their production builds invoke `scripts/generate-agent-surfaces.mjs` to add one explicit Markdown representation per eligible route, the host's `llms.txt`, and the documentation-only `llms-full.txt`. Generated public artifacts stay in ignored build output. Edit the owning page or catalogue instead of a generated file.

The marketing route manifest and generated documentation catalogue own route identity and policy. See [production readiness](production-readiness.md#agent-readable-public-content) for the complete artifact contract, CI behavior, and root verification commands.
