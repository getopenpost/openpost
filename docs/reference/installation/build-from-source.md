# Build from source

Use the repository's pinned Devenv toolchain on a machine with enough resources to build the web and Go projects.

## Set up the project

```bash
git clone https://github.com/getopenpost/openpost.git
cd openpost
direnv allow
bun run setup
```

## Build OpenPost

```bash
bun run build -- frontend
bun run build -- backend
```

Build the frontend first so the Go server embeds the current web app. The executable is `apps/server/openpost`. Run `bun run build` for all projects.

For local development, use the steps in [Development Setup](../../development/setup.md).
