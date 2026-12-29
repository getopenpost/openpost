# npm SDK and CLI packages

The plain npm packages are `@getopenpost/sdk` (TypeScript client in `packages/sdk/`) and `@getopenpost/cli` (binary wrapper in `packages/cli/`). Both use independent SemVer and trusted publishing, mirroring `docs/agents/n8n-package-release.md`.

## One-time registry bootstrap

npm requires each package to exist before it can trust a GitHub Actions publisher. For each of `@getopenpost/sdk` and `@getopenpost/cli`, once from a maintainer workstation:

1. `cd packages/sdk` (or `packages/cli`), then `npm publish --access public` a `0.0.0` placeholder. Never publish a real version from a workstation; provenance must come from CI.
2. In the npm package settings, trust `getopenpost/openpost` and `.github/workflows/release.yml` as a GitHub Actions publisher, exactly like the n8n package.

The release workflow publishes real versions through `publish-sdk` and `publish-cli`.

## Routine releases

Every publishable change under `packages/sdk/` or `packages/cli/` must increase that package's stable version. The `packages` CI job runs `bun scripts/npm-package-release.mjs check-version --package <dir> --base <base> --head <sha>` for each package directory. PRs use the PR base commit. Main and nightly runs use the previous published release. The job also checks, tests and builds each package and inspects its payload with `npm pack --dry-run --ignore-scripts`.

Edits limited to `src/**/*.test.ts` do not require a version increase because both package builds exclude those files. Any accompanying publishable change still requires a bump. The payload check rejects compiled test files in `dist`, so this exception cannot admit accidentally shipped tests.

The `v*` workflow publishes changed distributions. The SDK publishes alongside the Hosted deployment. The CLI wrapper waits for the public GitHub release because it downloads its binaries there.

1. `bun scripts/tasks.mjs check npm-packages` proves the exact sources, including the payload allowlist gate.
2. `bun scripts/npm-package-release.mjs publish --package <dir>` packs and either publishes an absent version once through trusted publishing or reconciles an existing version by tarball integrity. A version that exists with different content stops the release and requires a version increase.
3. `bun scripts/verify-published-npm-package.mjs --package-spec "$PACKAGE_SPEC" --integrity "$PACKAGE_INTEGRITY" --kind "$KIND"` (set `KIND` to `sdk` or `cli`) clean-installs the registry tarball, runs `npm audit signatures`, checks integrity, and loads the package. For the CLI it also proves the default release download end to end.
4. `verify-npm-live` installs the published wrapper after publication and runs its default download exactly as users hit it. The job reports failures without blocking the release.

## CLI release pin

`packages/cli/package.json` pins `openpost.releaseTag` to the GitHub release the wrapper installs by default. Rules:

- The pin must name a release that ships `.sha256` checksum assets. Older releases fail closed unless `OPENPOST_CLI_ALLOW_UNVERIFIED=1` is set.
- For a CLI change, `scripts/release-identities.mjs` sets the upcoming tag during release preparation and bumps the wrapper patch version if needed.
- Keep `packages/cli/src/version.ts` and the lockfile aligned with the manifest version. Run the complete `bun run check -- npm-packages` gate before tagging; the version-increase check alone does not verify these values.
- The CLI publishes after `publish-release`, so the pinned release is public when the wrapper ships and the live download proof runs against it. If release inspection ever fails, verification fails closed instead of silently skipping.

## Update checks

The instance update system (`/api/v1/admin/update-status`) compares the running server against GitHub releases and is unaffected by npm state. The CLI wrapper downloads from those same GitHub releases, so the server remains the single source of truth for what "latest" means.
