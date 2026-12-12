# Run OpenPost locally

Install Git and the Bun version pinned in `package.json`. For the full app, use
Devenv or put Node.js 24, Go and PostgreSQL 17 (including the server tools) on
your PATH. The server's `go.mod` sets the required Go version. The root commands
default to `GOTOOLCHAIN=auto` so Go can fetch it.

For frontend, marketing or docs work with just Git, Bun and Node.js, use
[scoped setup](#prepare-a-single-site) instead.

```bash
git clone https://github.com/getopenpost/openpost.git
cd openpost
bun dev
```

Open the URL printed after `OpenPost ready`. Vite serves the app and forwards
requests to the Go API. Both listen on loopback. Each checkout gets its own
hostname, ports and data under `.devenv/state/app/`. The server starts a private
PostgreSQL instance and creates its own credentials. Press Ctrl+C to stop the
app and database. Run `bun dev` again to reopen the same data.

The first run installs locked dependencies. To prepare for tests or refresh
dependencies after switching branches, run `bun run setup`. It also generates
translations, synchronizes both SvelteKit apps and installs Playwright Chromium.
Use `bun run doctor` to check the tool paths and browser installation.

The default pair uses local storage, its own database and its own signing and
encryption keys. To use your own database, keys or storage, run `bun dev backend` and
`bun dev frontend` in separate terminals. The API reads `apps/server/.env`
without executing it. Keep credentials there and leave that file untracked.
Register provider OAuth callbacks for the URL printed by the frontend.

## Prepare a single site

From a fresh checkout, linked worktree or cloud agent, choose one command.
Each installs the locked workspace dependencies and prepares the shared UI.
These scopes skip Go, PostgreSQL and the Chromium download.

| Command                   | Additional preparation                                      |
| ------------------------- | ----------------------------------------------------------- |
| `bun run setup frontend`  | Generate translations and sync the app with SvelteKit.      |
| `bun run setup marketing` | Generate translations and sync the marketing site.          |
| `bun run setup docs`      | Prepare documentation from the checked-in OpenAPI contract. |

Use the same scope with `bun run doctor` to check your tools or `bun dev` to
start that site. For example, `bun dev docs` starts the documentation server.
The frontend alone needs a running API for data. Set
`OPENPOST_DEV_BACKEND_URL` to point it at another development server.
Use `bun run setup --help` to list scopes and `bun run setup docs --plan`
to inspect the steps without running them.

`bun run check -- docs` and `bun run check -- marketing` use the JavaScript
toolchain. `bun run check -- frontend` and `bun run build -- docs` also need
Go to regenerate contracts. Browser suites need Chromium.

## Use the pinned tools

Root commands look for the local Devenv profile. A linked worktree can reuse
the main checkout's binaries when its toolchain inputs match. Database files,
uploads and environment files stay in the current checkout. If the server
tools are missing, `bun dev` and `bun run setup` can start Devenv themselves.
`bun run doctor` shows the resolved versions and paths. It can run before
dependencies are installed.

If Bun is unavailable, enter the project with `devenv shell` first. For automatic
shell activation, configure the direnv hook and run `direnv allow` once per checkout.
On Hermes, provision Nix, Devenv and direnv through the host configuration.
On Linux, use the shell for Nix Chromium and the shared libraries required by
prebuilt Node modules. On NixOS, enable `programs.nix-ld` so downloaded
executables such as esbuild can start.

## Run the Devenv services

Use `devenv up -d` for the Devenv proxy and its separate PostgreSQL 17
service. Find the app hostname with `devenv eval processes.frontend.proxy.hostname`.
The proxy needs Devenv 2.4 or newer and can request sudo on Linux to bind port 80.
The app uses `openpost_dev` and tests use the `openpost` admin database.
These services keep their own data separate from `bun dev`. Stop them with
`devenv down`.

`devenv up --profile hosted -d postgres rustfs` adds S3-compatible storage to
the default PostgreSQL. Run
`devenv --profile hosted shell -- bash scripts/test-hosted-data-plane.sh` for the
same migration, queue and object-storage tests CI runs, then `devenv down`.

## Commands

```bash
bun run format
bun run format:check
bun run lint
bun run check
bun run test
bun run build
bun run verify
bun run release -- plan
```

The `format`, `format:check`, `lint`, `check`, `test`, and `build` commands
accept one optional scope after `--`: `frontend`, `backend`, `cli`, `marketing`,
or `docs`. For example, use
`bun run check -- frontend` while changing the app. Omit the scope for the
complete repository gate. Use `bun run test -- e2e` or `e2e-app`
for browser suites. Focused repository policies use
`bun run check -- <policy>`, such as `bun run check -- contracts`.
The release subcommands are `plan`, `preflight`, `check`, `check-full`, `status`,
`prepare`, `promote`, and `prod`; see [Releases and Versioning](releases.md).

Turbo keeps its task cache in `.turbo/cache` inside each checkout. Finite root
tasks delete entries untouched for 14 days.

Frontend Turbo entries omit the immutable editor model and audio trees. A cache
restore links the current tracked files into the complete frontend artifact
before Go packaging, and generated SvelteKit, Go embed, and Android trees share
those files when the filesystem supports hard links. CI keeps its Turbo cache
ephemeral because exact-run source-map uploads must still execute, and jobs that
do not build the application omit the large editor trees from their partial
checkout. Use `docker-cache-status` and `docker-cache-prune` to inspect Docker
storage and bound unused BuildKit cache without deleting images, containers, or
volumes. Local backend builds reuse the content-addressed Go cache; clean CI
runners still compile the release candidate from their exact checkout.
Development runs, tests, vulnerability scans, and lint use the `dev` build tag
so embedded frontend assets do not accumulate there.
On a 16 GiB Mac, set Docker Desktop to 10 GB memory and 4 GB swap before local
release-image builds; release preflight rejects a macOS Docker VM below the
verified memory floor.

Entering Devenv installs tracked pre-commit and pre-push gates. They check the
relevant changed files for whitespace, conflict markers, formatting, Svelte
parse errors, Go formatting, shell syntax, and Nix syntax. They do not run
tests or production builds. Run `bun run preflight` before a release.
Use `bun run verify` for a high-risk change that needs local production builds,
and rely on tag CI for the complete qualification.

`bun run build` prepares generated documentation inputs, builds the app and
sites, packages the frontend for the Go embed, and builds the backend and CLI.
Use a scope when you need only one part, such as
`bun run build -- frontend`.

Oxfmt owns frontend formatting and Oxlint owns JavaScript and TypeScript lint.
ESLint remains in the frontend gate for Svelte template rules that Oxlint cannot
evaluate. Turbo caches these independent checks, frontend type checks, tests,
and builds by content, so an unchanged repeat restores the prior result while a
relevant source or configuration change runs the full owning tool.
