#!/usr/bin/env bash
set -euo pipefail

root="$(git rev-parse --show-toplevel)"
cd "$root"

if [ "$#" -gt 1 ] || { [ "$#" -eq 1 ] && [ "$1" != "--all-history" ]; }; then
  echo "Usage: scripts/scan-secrets.sh [--all-history]" >&2
  exit 2
fi

expected_version="${OPENPOST_GITLEAKS_VERSION:-8.30.1}"
if ! command -v gitleaks >/dev/null 2>&1; then
  echo "secret-scan: gitleaks is required; use the project Devenv" >&2
  exit 1
fi
actual_version="$(gitleaks version)"
if [ "$actual_version" != "$expected_version" ]; then
  echo "secret-scan: expected gitleaks $expected_version, found $actual_version" >&2
  exit 1
fi
if [ "$(git rev-parse --is-shallow-repository)" = "true" ]; then
  echo "secret-scan: complete Git history is required" >&2
  exit 1
fi

redacted_flags=(--redact=100 --verbose --no-banner --no-color --timeout=300)
if [ "${1:-}" = "--all-history" ]; then
  log_options="--full-history --all --diff-filter=tuxdb"
  full_dir_scan=1
else
  head_revision="${OPENPOST_SECRET_SCAN_HEAD:-HEAD}"
  base_revision="${OPENPOST_SECRET_SCAN_BASE:-}"
  if ! git rev-parse --verify --quiet "$head_revision^{commit}" >/dev/null; then
    echo "secret-scan: candidate head is not a commit" >&2
    exit 1
  fi
  if [ -z "$base_revision" ] || ! git rev-parse --verify --quiet "$base_revision^{commit}" >/dev/null; then
    base_revision="$(git merge-base "$head_revision" origin/main 2>/dev/null || true)"
  fi
  if [ -z "$base_revision" ]; then
    base_revision="$(git rev-parse --verify --quiet "$head_revision^" 2>/dev/null || true)"
  fi
  if [ -n "$base_revision" ]; then
    log_options="--full-history --diff-filter=tuxdb $base_revision..$head_revision"
  else
    log_options="--max-count=1 --diff-filter=tuxdb $head_revision"
  fi
  if [ "${CI:-}" = "true" ] || [ "${OPENPOST_SECRET_SCAN_FULL:-0}" = "1" ]; then
    full_dir_scan=1
  else
    full_dir_scan=0
  fi
fi

gitleaks git "${redacted_flags[@]}" --log-opts="$log_options" "$root"

snapshot_root="$(mktemp -d "${TMPDIR:-/tmp}/openpost-secret-scan.XXXXXX")"
trap 'rm -rf -- "$snapshot_root"' EXIT
tracked_snapshot="$snapshot_root/tracked"
mkdir "$tracked_snapshot"

# Always include gitleaks config and ignore rules in the snapshot.
for meta in .gitleaks.toml .gitleaksignore; do
  if [ -f "./$meta" ]; then
    ln "./$meta" "$tracked_snapshot/$meta" 2>/dev/null || cp "./$meta" "$tracked_snapshot/$meta"
  fi
done

if [ "$full_dir_scan" -eq 1 ]; then
  # Hardlink tracked files on the same filesystem (0-byte copy, ~100ms instead of
  # tarring and extracting 330+ MiB of assets), falling back to cp across devices.
  bun -e '
    import { execFileSync } from "node:child_process";
    import { copyFileSync, existsSync, linkSync, lstatSync, mkdirSync, symlinkSync, readlinkSync } from "node:fs";
    import path from "node:path";
    const dest = process.argv[1];
    const files = execFileSync("git", ["ls-files", "--cached", "-z"], { maxBuffer: 64 << 20 })
      .toString("utf8").split("\0").filter(Boolean);
    const dirs = new Set();
    for (const file of files) {
      if (!existsSync(file)) continue;
      const target = path.join(dest, file);
      const dir = path.dirname(target);
      if (!dirs.has(dir)) { mkdirSync(dir, { recursive: true }); dirs.add(dir); }
      const stat = lstatSync(file);
      if (stat.isSymbolicLink()) {
        try { symlinkSync(readlinkSync(file), target); } catch {}
      } else if (stat.isFile()) {
        try { linkSync(file, target); } catch { copyFileSync(file, target); }
      }
    }
  ' "$tracked_snapshot"
  gitleaks dir "${redacted_flags[@]}" \
    --config "$tracked_snapshot/.gitleaks.toml" \
    --gitleaks-ignore-path "$tracked_snapshot" \
    "$tracked_snapshot"
else
  # Local runs already scanned all candidate commits above; scan any working-tree
  # or staged modifications without copying the entire 6,500-file repository.
  changed_count="$(bun -e '
    import { execFileSync } from "node:child_process";
    import { copyFileSync, existsSync, linkSync, lstatSync, mkdirSync } from "node:fs";
    import path from "node:path";
    const dest = process.argv[1];
    const collect = (args) => execFileSync("git", args, { maxBuffer: 64 << 20 })
      .toString("utf8").split("\0").filter(Boolean);
    const files = new Set([
      ...collect(["diff", "--name-only", "--diff-filter=ACMR", "-z"]),
      ...collect(["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"]),
      ...collect(["ls-files", "--others", "--exclude-standard", "-z"]),
    ]);
    let count = 0;
    for (const file of files) {
      if (!existsSync(file)) continue;
      const stat = lstatSync(file);
      if (!stat.isFile()) continue;
      const target = path.join(dest, file);
      mkdirSync(path.dirname(target), { recursive: true });
      try { linkSync(file, target); } catch { copyFileSync(file, target); }
      count++;
    }
    process.stdout.write(String(count));
  ' "$tracked_snapshot")"
  if [ "$changed_count" -gt 0 ]; then
    gitleaks dir "${redacted_flags[@]}" \
      --config "$tracked_snapshot/.gitleaks.toml" \
      --gitleaks-ignore-path "$tracked_snapshot" \
      "$tracked_snapshot"
  fi
fi

echo "secret-scan: candidate history and current files passed"
