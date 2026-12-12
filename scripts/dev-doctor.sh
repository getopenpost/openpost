#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"

warning_count=0

warn() {
  printf 'WARN  %s\n' "$*"
  warning_count=$((warning_count + 1))
}

pass() {
  printf 'OK    %s\n' "$*"
}

printf 'OpenPost development doctor\n\n'

available_kb="$(df -Pk "$repo_root" | awk 'NR == 2 { print $4 }')"
available_gb=$((available_kb / 1024 / 1024))
if ((available_kb < 10 * 1024 * 1024)); then
  warn "Only ${available_gb} GiB is free; long verification and release work should start with at least 10 GiB."
else
  pass "${available_gb} GiB of disk space is free."
fi

status="$(git status --short)"
if [[ -n "$status" ]]; then
  changed_count="$(printf '%s\n' "$status" | wc -l | tr -d ' ')"
  warn "The worktree has ${changed_count} changed or untracked path(s); audit them before staging or releasing."
else
  pass "The worktree is clean."
fi

branch="$(git branch --show-current)"
if upstream="$(git rev-parse --abbrev-ref '@{upstream}' 2>/dev/null)"; then
  read -r ahead behind < <(git rev-list --left-right --count "HEAD...${upstream}")
  if ((ahead > 0 || behind > 0)); then
    warn "${branch:-detached HEAD} is ${ahead} commit(s) ahead and ${behind} behind ${upstream}."
  else
    pass "${branch:-detached HEAD} matches ${upstream}."
  fi
else
  warn "${branch:-detached HEAD} has no configured upstream."
fi

worktree_paths="$(git worktree list --porcelain | awk '/^worktree / { print substr($0, 10) }')"
worktree_count="$(printf '%s\n' "$worktree_paths" | awk 'NF { count++ } END { print count + 0 }')"
if ((worktree_count > 1)); then
  warn "${worktree_count} linked worktrees are registered; remove completed temporary worktrees after verifying their branches."
  printf '%s\n' "$worktree_paths" | sed 's/^/      /'
else
  pass "No extra linked worktrees are registered."
fi

prunable_worktrees="$(git worktree prune --dry-run --verbose 2>&1 || true)"
if [[ -n "$prunable_worktrees" ]]; then
  warn "Prunable worktree metadata exists:"
  printf '%s\n' "$prunable_worktrees" | sed 's/^/      /'
fi

if [[ ! -x node_modules/.bin/playwright || ! -f packages/ui/dist/index.js ]]; then
  warn "Workspace dependencies are missing or incomplete. Run bun run setup."
elif browser_path="$(
  bun --no-install --eval \
    'import { chromium } from "@playwright/test"; process.stdout.write(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || chromium.executablePath())' \
    2>/dev/null
)" && [[ -x "$browser_path" ]]; then
  pass "Playwright Chromium is installed."
else
  warn "Playwright Chromium is missing. Run bun run browser:install."
fi

for tool in bun git go postgres; do
  if location="$(command -v "$tool")"; then
    pass "$tool is available at $location."
  else
    if [[ "$tool" == git ]]; then warn "Git is unavailable."; fi
  fi
done

if [[ -n "${1:-}" ]]; then
  warn "$1"
elif [[ -n "${OPENPOST_TEST_POSTGRES_URL:-}" ]] && pg_isready -q -t 2 -d "$OPENPOST_TEST_POSTGRES_URL"; then
  pass "The configured PostgreSQL test server accepts connections."
elif [[ -n "${CI:-}" ]]; then
  warn "CI needs OPENPOST_TEST_POSTGRES_URL pointing to a reachable test server."
else
  pass "PostgreSQL tools are available. Backend and app browser tests start an isolated server on demand."
fi

printf '\n'
if ((warning_count > 0)); then
  printf 'Doctor finished with %d warning(s).\n' "$warning_count"
else
  printf 'Doctor finished cleanly.\n'
fi
