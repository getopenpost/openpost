# Frontend

The web app uses SvelteKit, Svelte 5 runes, Tailwind CSS and Paraglide. Use the typed client generated from the backend OpenAPI contract. Keep the static adapter output compatible with the [Go embed](architecture.md#static-sveltekit-in-one-go-binary).

## Shared controls

Import controls directly from `@openpost/ui/components/<name>` in web and marketing. Add or change controls in `packages/ui/src/lib/components/`. Keep visible native `input`, `select` and `textarea` elements inside the shared primitives.

Check [product screenshots](screenshots.md) when a change affects a captured screen.

## Browser storage

Give each browser key, database, store, folder and cache a `sign_out` decision in [the privacy inventory](../../packages/legal-policy/src/privacy-inventory.json). Name the parent `database` for stores. Run `bun scripts/generate-sign-out-storage.mjs` after edits and `bun run check -- legal-policy` to check coverage and the generated list.

Sign-out, account deletion and a change of account clear private data. Session expiry keeps unfinished work for the same account. A first sign-in keeps drafts brought in from free tools. Guest designs, their media and local project folders stay on the device. The video library and recoverable recordings also stay because they may be the only copy. Only their owner sees them in the app. Guests can open unclaimed items. The first account to sign in claims them. An older item that names a saver still belongs to that account. If a running recording loses its session, the recorder stops and saves it for its owner.

Sign-out starts cleanup immediately. Each completed step leaves the pending list. A new page retries unfinished steps, and a different account waits for cleanup to finish. Await sign-in before loading that account’s Workspace. On account changes, a free-tool transfer that has no actor yet survives. Explicit sign-out clears all transfers.

## Browser baseline

The normal application baseline is Safari 16.4 and equivalents. Tailwind 4
already requires Safari 16.4, and the theme runtime depends on regex
lookbehind, which Safari gained in 16.4. Removing an avoidable failure on an
older engine (for example the `@asamuzakjp/css-color` detector patch) does not
certify the whole application there.

Keep unsupported-browser failures out of stale-chunk reload recovery:
reloading identical bytes into the same engine cannot add the missing
capability. Theme startup reports them under the `theme_unsupported_browser`
boundary and keeps the CSS fallback. Probes for a single engine feature must
use `new RegExp('(?<=a)b')` inside `try/catch`, never a lookbehind literal
that an older parser rejects before the catch executes.

## Useful commands

Run `bun dev` for local work. Stop it before building the frontend in the same checkout because the translation layouts differ.

```bash
bun run check -- frontend
bun run lint -- frontend
bun run test -- frontend
bun run check -- ui-consistency
bun run build -- frontend
```

The cached frontend task owns the compiled files in `apps/web/build` and omits
the tracked immutable editor model and audio trees from its cache entry. Vite
receives a temporary public tree without those assets, so it does not copy the
large files before the build links them into the final web output.
`bun run build -- frontend` checks the selected image bundle, model, and audio
manifests and their declared file sizes and SHA-256 digests, restores those
trees from `apps/web/static` with hard links when possible, refreshes both
generated web trees, validates the complete artifact, then replaces
`apps/server/cmd/openpost/public` atomically. Missing or partial sources fail before
an existing artifact changes.

## Translation generation

`apps/web` owns `src/lib/paraglide`. Its options live in
`apps/web/project.inlang/paraglide.config.js`, which both `generate:i18n` and
the Vite plugin read. Paraglide emits its own declarations, so `svelte-check`
can run straight after `generate:i18n`. Dev, checks and browser tests use locale modules; production
`vite build` switches to per-message modules so each message tree-shakes. Marketing reads shared web components
but never runs another generator against that directory.
