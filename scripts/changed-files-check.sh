#!/usr/bin/env bash
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"

mode="worktree"
hook_mode=0
# Lints changed web, marketing and UI site files as well. The Git hooks never ask for it.
lint=0
case "$(basename "$0")" in
  pre-commit)
    mode="staged"
    hook_mode=1
    ;;
  pre-push)
    mode="pushed-range"
    hook_mode=1
    ;;
esac

if [ "$hook_mode" -eq 0 ]; then
  mode_flag=""
  for argument in "$@"; do
    if [ "$argument" = "--lint" ] && [ "$lint" -eq 0 ]; then
      lint=1
      continue
    fi
    case "$mode_flag$argument" in
      --worktree | --staged | --pushed-range | --files0) mode_flag="$argument" ;;
      *)
        echo "Usage: scripts/changed-files-check.sh [--worktree|--staged|--pushed-range|--files0] [--lint]" >&2
        exit 2
        ;;
    esac
  done
  [ -z "$mode_flag" ] || mode="${mode_flag#--}"
fi

declare -a seen=()
declare -a files=() ranges=()
declare -a go_files=() shell_files=() nix_files=()
declare -a root_format=() frontend_format=() marketing_format=() ui_site_format=()
declare -a frontend_lint=() svelte_lint=() site_lint=()

add_file() {
  local file="$1"
  [ -n "$file" ] || return
  [ -f "$file" ] || return
  if [ "${#seen[@]}" -gt 0 ]; then
    for existing in "${seen[@]}"; do
      [ "$existing" = "$file" ] && return 0
    done
  fi
  seen+=("$file")
  files+=("$file")
}

push_lines=""
if [ "$mode" = "pushed-range" ]; then
  push_lines="$(cat)"

  if [ "${OPENPOST_SKIP_PUSH_CHECK:-0}" = "1" ]; then
    echo "changed-files-check: push check skipped (OPENPOST_SKIP_PUSH_CHECK=1)"
    exit 0
  fi

  saw_ref=0
  tag_only=1
  deletion_only=1
  while IFS=" " read -r local_ref local_sha remote_ref remote_sha ||
    [ -n "$local_ref$local_sha$remote_ref$remote_sha" ]; do
    [ -n "$local_ref$local_sha$remote_ref$remote_sha" ] || continue
    saw_ref=1
    case "$remote_ref" in
      refs/tags/*) ;;
      *) tag_only=0 ;;
    esac
    [ "$local_sha" = "0000000000000000000000000000000000000000" ] || deletion_only=0
  done <<< "$push_lines"

  if [ "$saw_ref" -eq 1 ] && [ "$tag_only" -eq 1 ]; then
    echo "changed-files-check: tag push detected, skipping (CI already gated)"
    exit 0
  fi
  if [ "$saw_ref" -eq 1 ] && [ "$deletion_only" -eq 1 ]; then
    echo "changed-files-check: deletion-only push detected, skipping"
    exit 0
  fi
fi

case "$mode" in
  files0)
    file=""
    while IFS= read -r -d '' file; do
      case "$file" in
        "" | /* | .. | ../* | */../* | */..)
          echo "changed-files-check: --files0 requires repository-relative paths" >&2
          exit 2
          ;;
      esac
      if [ -f "$file" ]; then add_file "$file"; fi
      file=""
    done
    if [ -n "$file" ]; then
      echo "changed-files-check: --files0 requires a terminating NUL" >&2
      exit 2
    fi
    ;;
  worktree)
    while IFS= read -r -d '' file; do add_file "$file"; done < <(
      git diff --name-only --diff-filter=ACMR -z
      git diff --cached --name-only --diff-filter=ACMR -z
      git ls-files --others --exclude-standard -z
    )
    ;;
  staged)
    while IFS= read -r -d '' file; do add_file "$file"; done < <(
      git diff --cached --name-only --diff-filter=ACMR -z
    )
    ;;
  pushed-range)
    zero="0000000000000000000000000000000000000000"
    while IFS=" " read -r local_ref local_sha remote_ref remote_sha ||
      [ -n "$local_ref$local_sha$remote_ref$remote_sha" ]; do
      [ -n "$local_ref$local_sha$remote_ref$remote_sha" ] || continue
      [ "$local_sha" != "$zero" ] || continue
      if [ "$remote_sha" = "$zero" ]; then
        base="$(git merge-base "$local_sha" origin/main 2>/dev/null || git rev-list --max-parents=0 "$local_sha" | tail -1)"
        range="$base..$local_sha"
      else
        range="$remote_sha..$local_sha"
      fi
      ranges+=("$range")
      while IFS= read -r -d '' file; do add_file "$file"; done < <(
        git diff --name-only --diff-filter=ACMR -z "$range"
      )
    done <<< "$push_lines"
    ;;
esac

if [ "${#files[@]}" -eq 0 ]; then
  echo "changed-files-check: no changed files"
  exit 0
fi

case "$mode" in
  worktree | files0)
    git diff --check
    git diff --cached --check
    ;;
  staged) git diff --cached --check ;;
  pushed-range)
    for range in "${ranges[@]}"; do
      git diff --check "$range"
    done
    ;;
esac

conflict_files="$(LC_ALL=C grep -lE '^(<<<<<<<|=======|>>>>>>>)' -- "${files[@]}" || true)"
if [ -n "$conflict_files" ]; then
  while IFS= read -r conflict_file; do
    [ -n "$conflict_file" ] || continue
    echo "changed-files-check: unresolved conflict marker in $conflict_file" >&2
  done <<< "$conflict_files"
  exit 1
fi

for file in "${files[@]}"; do
  case "$file" in
    *.go) go_files+=("$file") ;;
    *.sh) shell_files+=("$file") ;;
    *.nix) nix_files+=("$file") ;;
  esac

  case "$file" in
    apps/web/*)
      case "$file" in
        *.js | *.mjs | *.cjs | *.ts | *.tsx | *.jsx | *.svelte | *.json | *.jsonc | *.css | *.md | *.yml | *.yaml)
          frontend_format+=("${file#apps/web/}")
          ;;
      esac
      ;;
    apps/marketing/*)
      case "$file" in
        *.js | *.mjs | *.cjs | *.ts | *.tsx | *.jsx | *.svelte | *.json | *.css | *.md | *.yml | *.yaml)
          marketing_format+=("$file")
          ;;
      esac
      ;;
    apps/ui-site/*)
      case "$file" in
        *.js | *.mjs | *.cjs | *.ts | *.tsx | *.jsx | *.svelte | *.json | *.css | *.md | *.yml | *.yaml)
          ui_site_format+=("$file")
          ;;
      esac
      ;;
    *.js | *.mjs | *.cjs | *.ts | *.tsx | *.jsx | *.svelte | *.json | *.jsonc | *.css | *.md | *.yml | *.yaml)
      root_format+=("$file")
      ;;
  esac

  if [ "$lint" -eq 1 ]; then
    case "$file" in
      *.js | *.mjs | *.cjs | *.ts | *.mts | *.cts | *.svelte)
        case "$file" in
          apps/web/*) frontend_lint+=("${file#apps/web/}") ;;
          apps/marketing/* | apps/ui-site/*) site_lint+=("$file") ;;
        esac
        ;;
    esac
    case "$file" in
      apps/web/src/*.svelte | apps/web/src/*.svelte.ts | apps/web/src/*.svelte.js)
        svelte_lint+=("${file#apps/web/}")
        ;;
    esac
  fi
done

jobs=()
if [ "${#go_files[@]}" -gt 0 ]; then
  (unformatted="$(gofmt -l "${go_files[@]}")"; [ -z "$unformatted" ] || { printf '%s\n' "$unformatted"; exit 1; }) &
  jobs+=("$!")
fi
if [ "${#shell_files[@]}" -gt 0 ]; then
  (bash -n "${shell_files[@]}") &
  jobs+=("$!")
fi
if [ "${#nix_files[@]}" -gt 0 ]; then
  (nix-instantiate --parse "${nix_files[@]}" >/dev/null) &
  jobs+=("$!")
fi
if [ "${#root_format[@]}" -gt 0 ]; then
  (bun fmt --no-script --check --no-error-on-unmatched-pattern "${root_format[@]}") &
  jobs+=("$!")
fi
if [ "${#frontend_format[@]}" -gt 0 ]; then
  (cd apps/web && bun fmt --no-script --check "${frontend_format[@]}") &
  jobs+=("$!")
fi
if [ "${#marketing_format[@]}" -gt 0 ]; then
  (cd apps/marketing && bun fmt --no-script --check "${marketing_format[@]#apps/marketing/}") &
  jobs+=("$!")
fi
if [ "${#ui_site_format[@]}" -gt 0 ]; then
  (cd apps/ui-site && bun fmt --no-script --check "${ui_site_format[@]#apps/ui-site/}") &
  jobs+=("$!")
fi
# A linter's own configuration can ignore every file it is given.
if [ "${#frontend_lint[@]}" -gt 0 ]; then
  (cd apps/web && bun lint --no-script --no-error-on-unmatched-pattern "${frontend_lint[@]}") &
  jobs+=("$!")
fi
if [ "${#svelte_lint[@]}" -gt 0 ]; then
  (cd apps/web && bun lint --no-script --no-error-on-unmatched-pattern --config eslint.config.js "${svelte_lint[@]}") &
  jobs+=("$!")
fi
if [ "${#site_lint[@]}" -gt 0 ]; then
  (bun lint --no-script --no-error-on-unmatched-pattern --config apps/web/.oxlintrc.json "${site_lint[@]}") &
  jobs+=("$!")
fi

failed=0
if [ "${#jobs[@]}" -gt 0 ]; then
  for job in "${jobs[@]}"; do
    wait "$job" || failed=1
  done
fi
if [ "$failed" -ne 0 ]; then
  if [ "$mode" = "pushed-range" ]; then
    echo "" >&2
    echo "changed-files-check: FAILED. Fix the issues above, then push again." >&2
    echo "Bypass with: OPENPOST_SKIP_PUSH_CHECK=1 git push" >&2
  fi
  exit 1
fi

echo "changed-files-check: OK (${#files[@]} changed files)"
