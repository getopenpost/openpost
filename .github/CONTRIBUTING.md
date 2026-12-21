# Contributing to OpenPost

Install Git and the Bun version pinned in `package.json`. To run the full app,
use Devenv or install Node.js 24, Go and PostgreSQL 17.

```bash
git clone https://github.com/getopenpost/openpost.git
cd openpost
bun dev
```

Open the URL printed after `OpenPost ready`. Run `bun run setup` to prepare browser tests and `bun run doctor` to check your tools.

For a web-only checkout or cloud agent with Git, Bun and Node.js 24, run
`bun run setup frontend`, `bun run setup marketing` or `bun run setup docs`.
These skip Go, PostgreSQL and Chromium. Use the same scope with `bun dev`
or `bun run doctor`. See [scoped setup](../docs/development/setup.md#prepare-a-single-site)
for the tools each check requires.

Use [Conventional Commits](https://www.conventionalcommits.org/) because release versions are derived from commit intent:

- `fix:` and maintenance changes produce a patch release.
- `feat:` produces a minor release.
- `!` or a `BREAKING CHANGE:` footer produces a major release.

Before opening a pull request:

- Run the smallest relevant root gate while working. The pre-push hook checks changed-file syntax and formatting; use `bun run preflight` for a bounded broad check and reserve `bun run verify` for high-risk changes that need local production builds.
- Add notable behavior, migration, and operator changes to the canonical `CHANGELOG.md` under `Unreleased` or as a `docs/changes/<name>.md` fragment; the public changelog and release notes are generated from them at release time.
- Reuse the shared Shadcn-svelte form controls across app and marketing UI. `bun run check -- ui-consistency` rejects visible native form controls outside those primitives.
- Include migration notes for database changes and screenshots for visible UI changes.
- Never commit credentials, provider tokens, local dotenv files, or production data.

Read the [full development setup](https://openpo.st/docs/development/setup), [architecture guide](https://openpo.st/docs/development/architecture), [testing guide](https://openpo.st/docs/development/testing), and [release policy](https://openpo.st/docs/development/releases). Repository-specific rules live in [AGENTS.md](../AGENTS.md).
