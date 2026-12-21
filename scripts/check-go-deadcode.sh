#!/usr/bin/env bash
set -euo pipefail

repository_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
deadcode_version="v0.44.0"

run_deadcode() {
  go run "golang.org/x/tools/cmd/deadcode@${deadcode_version}" -test ./...
}

tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/openpost-go-deadcode.XXXXXX")"
trap 'rm -rf -- "$tmp_dir"' EXIT

modules=(apps/server apps/cli)
pids=()
for i in "${!modules[@]}"; do
  module="${modules[$i]}"
  (cd "${repository_root}/${module}" && run_deadcode) >"${tmp_dir}/${i}.out" 2>"${tmp_dir}/${i}.err" &
  pids+=("$!")
done

status=0
for i in "${!modules[@]}"; do
  module="${modules[$i]}"
  if ! wait "${pids[$i]}"; then
    cat "${tmp_dir}/${i}.err" >&2
    status=1
    continue
  fi
  output="$(cat "${tmp_dir}/${i}.out")"
  if [[ -n "${output//[[:space:]]/}" ]]; then
    printf 'Unreachable Go declarations in %s:\n%s\n' "${module}" "${output}" >&2
    status=1
  fi
done

if [[ "$status" -ne 0 ]]; then
  exit 1
fi

printf 'Checked backend and CLI packages with deadcode -test.\n'
