{
  pkgs,
  config,
  lib,
  ...
}:

# Go, Bun and Chromium come from apps/server and apps/web. Toolchain caches use
# their per-user defaults, so every worktree shares them without remapping.
let
  root = config.git.root;
  # Each checkout gets its own ports, hostnames and dev database, so parallel
  # worktrees can run `devenv up` side by side.
  worktreeId = builtins.substring 0 12 (builtins.hashString "sha256" (toString root));
  appHost = "openpost-${worktreeId}.localhost";
  backendPort = toString config.processes.backend.ports.http.value;
  state = "${root}/.devenv/state/dev";
  # PostgreSQL port derived from the checkout, in 55000-55999.
  postgresPort = 55000 + lib.mod (lib.fromHexString (builtins.substring 0 6 worktreeId)) 1000;
in
{
  dotenv.enable = true;

  packages = [
    pkgs.actionlint
    pkgs.ffmpeg
    pkgs.gifsicle
    pkgs.gitleaks
    pkgs.jq
    pkgs.ripgrep
    pkgs.uv
    # Records CLI demos (tests/capture/cli).
    pkgs.vhs
  ];

  # go.mod pins the patched Go release; fetch it when nixpkgs trails.
  env.GOTOOLCHAIN = "auto";

  # PostgreSQL 17 (contrib ships citext, pg_trgm and unaccent) is the only
  # database OpenPost supports, so it runs with every `devenv up`. The
  # `openpost` role is a superuser: Go tests clone a template database per test
  # (CREATE DATABASE) and one helper needs `session_replication_role`. `openpost`
  # is the admin database for tests; `openpost_dev` is the dev server's database.
  # The role attributes apply when the data directory is first created; delete
  # .devenv/state/postgres to re-initialize an older one.
  services.postgres = {
    enable = true;
    package = pkgs.postgresql_17;
    port = postgresPort;
    listen_addresses = "127.0.0.1";
    settings = {
      max_locks_per_transaction = 1024;
      max_connections = 256;
    };
    initialDatabases = [
      {
        name = "openpost";
        user = "openpost";
        pass = "openpost";
      }
      { name = "openpost_dev"; }
    ];
    initialScript = "ALTER ROLE openpost SUPERUSER CREATEDB;";
  };
  env.OPENPOST_TEST_POSTGRES_URL = "postgres://openpost:openpost@127.0.0.1:${toString config.env.PGPORT}/openpost?sslmode=disable";

  process.proxy.enable = true;
  processes = {
    backend = {
      ports.http.allocate = 8080;
      proxy.hostname = "openpost-api-${worktreeId}.localhost";
      env = {
        OPENPOST_PORT = backendPort;
        OPENPOST_APP_URL = "http://${appHost}";
        OPENPOST_PUBLIC_URL = "http://${appHost}";
        OPENPOST_DATABASE_URL = "postgres://openpost:openpost@127.0.0.1:${toString config.env.PGPORT}/openpost_dev?sslmode=disable";
        OPENPOST_DATABASE_URL_FILE = "";
        DATABASE_URL = "";
        DATABASE_URL_FILE = "";
        OPENPOST_STORAGE_DRIVER = "local";
        OPENPOST_MEDIA_PATH = "${state}/media";
      };
      exec = ''
        mkdir -p "${state}"
        until pg_isready -q -h 127.0.0.1 -p ${toString config.env.PGPORT}; do sleep 1; done
        cd "${root}/apps/server"
        exec go run -tags dev ./cmd/openpost
      '';
    };
    frontend = {
      ports.http.allocate = 5173;
      proxy.hostname = appHost;
      env.OPENPOST_DEV_BACKEND_URL = "http://127.0.0.1:${backendPort}";
      exec = ''
        cd "${root}/apps/web"
        exec bun run dev --host 127.0.0.1 --port ${toString config.processes.frontend.ports.http.value} --strictPort
      '';
    };
  };

  # `devenv up --profile hosted` adds S3-compatible storage next to the default
  # PostgreSQL. Then run `bash scripts/test-hosted-data-plane.sh`.
  profiles.hosted.module =
    { config, ... }:
    {
      services.rustfs.enable = true;
      env = {
        OPENPOST_TEST_S3_ENDPOINT = "http://127.0.0.1:${toString config.env.RUSTFS_PORT}";
        OPENPOST_TEST_S3_REGION = "us-east-1";
        OPENPOST_TEST_S3_ACCESS_KEY_ID = config.env.RUSTFS_ACCESS_KEY;
        OPENPOST_TEST_S3_SECRET_ACCESS_KEY = config.env.RUSTFS_SECRET_KEY;
        OPENPOST_TEST_S3_BUCKET = "openpost-dev";
      };
    };

  scripts.setup.exec = ''
    cd "${root}"
    bun install --frozen-lockfile
    bun run browser:install
    if (umask 077; set -o noclobber; cat apps/server/.env.example > apps/server/.env) 2>/dev/null; then
      echo "Created apps/server/.env; edit it with local credentials as needed"
    fi
  '';

  # The hook script selects its mode from its own name, so install copies.
  # Install into this repository's hooks, never `--git-path hooks`: with a global
  # core.hooksPath that resolves to the machine-wide directory and overwrites its
  # hooks for every repository. Pass-through global hooks run these.
  enterShell = ''
    if hooks="$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null)/hooks"; then
      for hook in pre-commit pre-push; do
        cmp -s scripts/changed-files-check.sh "$hooks/$hook" 2>/dev/null ||
          { mkdir -p "$hooks" && install -m 755 scripts/changed-files-check.sh "$hooks/$hook"; } 2>/dev/null || true
      done
    fi
  '';

  enterTest = ''
    go version
    bun --version
  '';
}
