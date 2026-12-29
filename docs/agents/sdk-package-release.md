# SDK package release

The npm package is `@getopenpost/sdk`. Its SemVer is independent from the OpenPost app version.

## Routine releases

Every publishable change under `packages/sdk/` must increase its stable package version. The `packages` CI job compares pull requests with their base commit and main and nightly candidates with the previous published release.

Version admission ignores only the compiler-excluded `src/**/*.test.ts` files, so test-only edits do not require a new version. Every other path under `packages/sdk/` still requires an increase, including build configuration, `README.md`, and the production side of a rename. The payload check rejects compiled `*.test.*` files in `dist`, so a test pulled in by a production import or stale output cannot ship.

When the SDK changes, the `v*` release workflow runs `publish-sdk` alongside the Hosted deployment.

1. An absent version publishes once through npm trusted publishing.
2. An existing version with the same tarball integrity is safe to reuse.
3. An existing version with different integrity stops the package job and requires a version increase. It does not block the app deployment.
4. An unclear publish result triggers registry reconciliation, not a blind retry.

The package job then verifies provenance, integrity and a clean registry install.

## Package-only release or recovery

Increase the version in `packages/sdk/package.json`, run `bun scripts/tasks.mjs check npm-packages`, commit and push to `main`, then run:

```bash
gh workflow run release.yml --ref main -f package=sdk
```

This dispatch publishes and verifies only the SDK, retaining trusted-publisher provenance without rebuilding or redeploying the app. Finish when that job succeeds and the registry serves the intended version.

Never reuse a published version with different contents. Bump the patch version instead.
