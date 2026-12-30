#!/usr/bin/env bash

set -euo pipefail

if [[ $# -eq 0 ]]; then
  echo "usage: release-asset-upload.sh <asset> [<asset> ...]" >&2
  exit 2
fi

: "${GITHUB_REF_NAME:?GITHUB_REF_NAME is required}"
: "${GITHUB_REPOSITORY:?GITHUB_REPOSITORY is required}"
: "${GH_TOKEN:?GH_TOKEN is required}"

retry_delay_seconds="${OPENPOST_RELEASE_ASSET_RETRY_DELAY_SECONDS:-3}"
[[ "$retry_delay_seconds" =~ ^[0-9]+$ ]] || {
  echo "OPENPOST_RELEASE_ASSET_RETRY_DELAY_SECONDS must be a non-negative integer." >&2
  exit 2
}

upload_timeout_seconds="${OPENPOST_RELEASE_ASSET_UPLOAD_TIMEOUT_SECONDS:-360}"
[[ "$upload_timeout_seconds" =~ ^[1-9][0-9]*$ ]] || {
  echo "OPENPOST_RELEASE_ASSET_UPLOAD_TIMEOUT_SECONDS must be a positive integer." >&2
  exit 2
}

total_budget_seconds="${OPENPOST_RELEASE_ASSET_TOTAL_BUDGET_SECONDS:-760}"
[[ "$total_budget_seconds" =~ ^[1-9][0-9]*$ ]] || {
  echo "OPENPOST_RELEASE_ASSET_TOTAL_BUDGET_SECONDS must be a positive integer." >&2
  exit 2
}

upload_concurrency="${OPENPOST_RELEASE_ASSET_CONCURRENCY:-4}"
[[ "$upload_concurrency" =~ ^[1-9][0-9]*$ ]] || {
  echo "OPENPOST_RELEASE_ASSET_CONCURRENCY must be a positive integer." >&2
  exit 2
}

speed_limit_bytes="${OPENPOST_RELEASE_ASSET_SPEED_LIMIT_BYTES:-8388608}"
[[ "$speed_limit_bytes" =~ ^[0-9]+$ ]] || {
  echo "OPENPOST_RELEASE_ASSET_SPEED_LIMIT_BYTES must be a non-negative integer." >&2
  exit 2
}

speed_time_explicit=0
if [[ -n "${OPENPOST_RELEASE_ASSET_SPEED_TIME_SECONDS:-}" ]]; then
  speed_time_explicit=1
fi
speed_time_seconds="${OPENPOST_RELEASE_ASSET_SPEED_TIME_SECONDS:-30}"
[[ "$speed_time_seconds" =~ ^[1-9][0-9]*$ ]] || {
  echo "OPENPOST_RELEASE_ASSET_SPEED_TIME_SECONDS must be a positive integer." >&2
  exit 2
}

max_attempts=4

for asset in "$@"; do
  if [[ ! -f "$asset" || ! -r "$asset" ]]; then
    echo "Release asset does not exist or is not readable: $asset" >&2
    exit 2
  fi
  size="$(wc -c < "$asset" | tr -d '[:space:]')"
  if [[ ! "$size" =~ ^[1-9][0-9]*$ ]]; then
    echo "Release asset is empty: $asset" >&2
    exit 2
  fi
done

umask 077
work_dir="$(mktemp -d "${TMPDIR:-/tmp}/openpost-release-upload.XXXXXX")"
trap 'rm -rf "$work_dir"' EXIT

curl_cfg="${work_dir}/curl.cfg"
escaped_token="${GH_TOKEN//\\/\\\\}"
escaped_token="${escaped_token//\"/\\\"}"
printf 'header = "Authorization: Bearer %s"\n' "$escaped_token" > "$curl_cfg"
chmod 0600 "$curl_cfg"

expected_prefix=$'true\tfalse\t'"$GITHUB_REF_NAME"$'\t'
release_id=""
upload_base=""

for attempt in $(seq 1 20); do
  if release_state="$(gh release view "$GITHUB_REF_NAME" \
    --repo "$GITHUB_REPOSITORY" \
    --json databaseId,isDraft,isPrerelease,tagName \
    --jq '[.isDraft, .isPrerelease, .tagName, .databaseId] | @tsv' 2>/dev/null)" &&
    [[ "$release_state" == "${expected_prefix}"* ]]; then
    candidate_id="${release_state#"$expected_prefix"}"
    if [[ "$candidate_id" =~ ^[1-9][0-9]*$ ]] &&
      raw_upload_url="$(gh api "repos/${GITHUB_REPOSITORY}/releases/${candidate_id}" 2>/dev/null |
        jq -r --arg tag "$GITHUB_REF_NAME" 'select(.draft == true and .prerelease == false and .tag_name == $tag) | .upload_url // empty' 2>/dev/null)" &&
      [[ "$raw_upload_url" == http://* || "$raw_upload_url" == https://* ]]; then
      release_id="$candidate_id"
      upload_base="${raw_upload_url%%\{*}"
      break
    fi
  fi

  if [[ "$attempt" -eq 20 ]]; then
    echo "The draft release did not become visible with the expected state." >&2
    exit 1
  fi

  echo "Draft release is not visible yet; retrying (${attempt}/20)." >&2
  sleep "$retry_delay_seconds"
done

list_release_assets() {
  local target_file="$1"
  local list_attempt
  for list_attempt in $(seq 1 3); do
    if gh api --paginate "repos/${GITHUB_REPOSITORY}/releases/${release_id}/assets?per_page=100" > "$target_file"; then
      return 0
    fi
    if [[ "$list_attempt" -lt 3 ]]; then
      sleep "$retry_delay_seconds"
    fi
  done
  return 1
}

initial_assets_file="${work_dir}/initial-assets.json"
list_release_assets "$initial_assets_file"

delete_asset_by_id() {
  local asset_id="$1"
  local err_file
  err_file="$(mktemp "${work_dir}/delete.XXXXXX")"
  if ! gh api -X DELETE "repos/${GITHUB_REPOSITORY}/releases/assets/${asset_id}" >/dev/null 2>"$err_file"; then
    if grep -qE 'HTTP 404|Not Found' "$err_file"; then
      rm -f "$err_file"
      return 0
    fi
    cat "$err_file" >&2
    rm -f "$err_file"
    return 1
  fi
  rm -f "$err_file"
}

clobber_existing_assets() {
  local asset_name="$1"
  local source_file="$2"
  local ids_file
  ids_file="$(mktemp "${work_dir}/ids.XXXXXX")"
  if ! jq -r --arg name "$asset_name" '.[] | select(.name == $name) | .id' "$source_file" > "$ids_file"; then
    rm -f "$ids_file"
    return 1
  fi
  local existing_id
  while IFS= read -r existing_id; do
    [[ -n "$existing_id" ]] || continue
    if ! delete_asset_by_id "$existing_id"; then
      rm -f "$ids_file"
      return 1
    fi
  done < "$ids_file"
  rm -f "$ids_file"
}

# Retry ladder (4 attempts, strictly bounded by total_budget_seconds=760s so
# worst-case upload + backoff fits inside build-binaries' 15-minute job timeout):
# - Attempt 1: 8 MiB/s floor over 30s, max_time=170s (> 600 MiB / 8 MiB/s + 90s).
# - Attempt 2: 5 MiB/s floor over 40s, max_time=215s (> 600 MiB / 5 MiB/s + 90s).
# - Attempts 3-4: speed-limit disabled, max_time=360s (capped by remaining
#   budget) so sustained global slowdowns and >40s HTTP 201 finalization pauses
#   complete cleanly without aborting.
attempt_max_time_for() {
  local attempt="$1"
  local remaining="$2"
  local cap="$upload_timeout_seconds"
  if [[ "$attempt" -eq 1 && "$cap" -gt 170 ]]; then
    cap=170
  elif [[ "$attempt" -eq 2 && "$cap" -gt 215 ]]; then
    cap=215
  fi
  if [[ "$cap" -gt "$remaining" ]]; then
    cap="$remaining"
  fi
  printf '%s' "$cap"
}

attempt_speed_limit_for() {
  local attempt="$1"
  if [[ "$speed_limit_bytes" -eq 0 || "$attempt" -ge 3 ]]; then
    printf '0'
    return
  fi
  local limit="$speed_limit_bytes"
  if [[ "$attempt" -eq 2 ]]; then
    limit=$((speed_limit_bytes * 5 / 8))
    if [[ "$limit" -lt 1 ]]; then
      limit=1
    fi
  fi
  printf '%s' "$limit"
}

attempt_speed_time_for() {
  local attempt="$1"
  if [[ "$attempt" -eq 2 && "$speed_time_explicit" -eq 0 ]]; then
    printf '%s' "$((speed_time_seconds + 10))"
    return
  fi
  printf '%s' "$speed_time_seconds"
}

upload_single_asset() {
  local file="$1"
  local asset_name file_size encoded_name upload_url attempt asset_started
  asset_name="$(basename -- "$file")"
  file_size="$(wc -c < "$file" | tr -d '[:space:]')"
  encoded_name="$(jq -rn --arg v "$asset_name" '$v | @uri')"
  upload_url="${upload_base}?name=${encoded_name}"
  asset_started="$(date +%s)"

  for attempt in $(seq 1 "$max_attempts"); do
    local now elapsed remaining min_attempt_budget
    now="$(date +%s)"
    elapsed=$((now - asset_started))
    remaining=$((total_budget_seconds - elapsed))
    min_attempt_budget=60
    if [[ "$upload_timeout_seconds" -lt "$min_attempt_budget" ]]; then
      min_attempt_budget=1
    fi
    if [[ "$attempt" -gt 1 && "$remaining" -lt "$min_attempt_budget" ]]; then
      echo "Release asset upload exhausted ${total_budget_seconds}s budget after ${elapsed}s before attempt ${attempt}/${max_attempts}: ${asset_name}" >&2
      return 1
    fi
    if [[ "$remaining" -lt 1 ]]; then
      remaining=1
    fi

    local assets_file response_file err_file
    response_file="$(mktemp "${work_dir}/resp.XXXXXX")"
    err_file="$(mktemp "${work_dir}/err.XXXXXX")"

    if [[ "$attempt" -eq 1 ]]; then
      assets_file="$initial_assets_file"
    else
      assets_file="$(mktemp "${work_dir}/assets.XXXXXX")"
      if ! gh api --paginate "repos/${GITHUB_REPOSITORY}/releases/${release_id}/assets?per_page=100" > "$assets_file" 2>"$err_file"; then
        echo "Failed to list release assets before retrying ${asset_name} (attempt ${attempt}/${max_attempts}): $(cat "$err_file")" >&2
        rm -f "$assets_file" "$response_file" "$err_file"
        if [[ "$attempt" -eq "$max_attempts" ]]; then
          echo "Release asset upload failed after ${max_attempts} attempts: ${asset_name}" >&2
          return 1
        fi
        sleep $((attempt * retry_delay_seconds))
        continue
      fi
    fi

    if ! clobber_existing_assets "$asset_name" "$assets_file"; then
      echo "Failed to remove existing release asset ${asset_name} (attempt ${attempt}/${max_attempts})." >&2
      [[ "$attempt" -gt 1 ]] && rm -f "$assets_file"
      rm -f "$response_file" "$err_file"
      if [[ "$attempt" -eq "$max_attempts" ]]; then
        echo "Release asset upload failed after ${max_attempts} attempts: ${asset_name}" >&2
        return 1
      fi
      sleep $((attempt * retry_delay_seconds))
      continue
    fi
    [[ "$attempt" -gt 1 ]] && rm -f "$assets_file"

    local max_time speed_limit speed_time
    max_time="$(attempt_max_time_for "$attempt" "$remaining")"
    speed_limit="$(attempt_speed_limit_for "$attempt")"
    speed_time="$(attempt_speed_time_for "$attempt")"

    # Use HTTP/1.1 streaming (-T) with adaptive low-speed abort on early
    # attempts and an unfloored fallback on late attempts: Go/HTTP2 uploads to
    # uploads.github.com occasionally stall onto ~1-2 MB/s paths for 5-7
    # minutes without erroring, whereas reconnecting over HTTP/1.1 restores
    # 15-35 MB/s immediately.
    local curl_args=(
      --http1.1
      --globoff
      --silent
      --show-error
      --connect-timeout 15
      --max-time "$max_time"
      -K "$curl_cfg"
      -X POST
      -H "Accept: application/vnd.github+json"
      -H "X-GitHub-Api-Version: 2022-11-28"
      -H "Content-Type: application/octet-stream"
      -H "Expect:"
      -T "$file"
      --output "$response_file"
      --write-out '%{http_code}\t%{size_upload}\t%{speed_upload}\t%{time_total}'
    )
    if [[ "$speed_limit" -gt 0 ]]; then
      curl_args+=(--speed-limit "$speed_limit" --speed-time "$speed_time")
    fi

    local curl_status=0
    local curl_meta=""
    curl_meta="$(curl "${curl_args[@]}" "$upload_url" 2>"$err_file")" || curl_status=$?

    if [[ "$curl_status" -eq 0 ]]; then
      local http_code uploaded_bytes speed_bps elapsed_s
      IFS=$'\t' read -r http_code uploaded_bytes speed_bps elapsed_s <<< "$curl_meta"
      if [[ "$http_code" == "201" && "$uploaded_bytes" == "$file_size" ]] &&
        jq -e --arg name "$asset_name" --argjson size "$file_size" \
          '.name == $name and .state == "uploaded" and .size == $size' \
          "$response_file" >/dev/null 2>&1; then
        local speed_mb
        speed_mb="$(awk -v bps="${speed_bps:-0}" 'BEGIN { printf "%.1f", bps / 1048576 }')"
        echo "Uploaded ${asset_name} (${file_size} bytes in ${elapsed_s}s, ${speed_mb} MiB/s, attempt ${attempt}/${max_attempts})."
        rm -f "$response_file" "$err_file"
        return 0
      fi
      echo "Release asset upload returned unexpected response for ${asset_name} (HTTP ${http_code:-unknown}, attempt ${attempt}/${max_attempts}): $(head -c 500 "$response_file")" >&2
    else
      local err_text
      err_text="$(tr '\n' ' ' < "$err_file")"
      if [[ "$curl_status" -eq 28 ]]; then
        echo "Release asset upload timed out or stalled for ${asset_name} (attempt ${attempt}/${max_attempts}, max=${max_time}s, min_speed=${speed_limit}B/s/${speed_time}s): ${err_text}" >&2
      else
        echo "Release asset upload failed for ${asset_name} (curl exit ${curl_status}, attempt ${attempt}/${max_attempts}): ${err_text}" >&2
      fi
    fi

    rm -f "$response_file" "$err_file"

    if [[ "$attempt" -eq "$max_attempts" ]]; then
      echo "Release asset upload failed after ${max_attempts} attempts: ${asset_name}" >&2
      return 1
    fi

    local backoff_seconds now_after elapsed_after remaining_after
    backoff_seconds=$((attempt * retry_delay_seconds))
    now_after="$(date +%s)"
    elapsed_after=$((now_after - asset_started))
    remaining_after=$((total_budget_seconds - elapsed_after - backoff_seconds))
    if [[ "$remaining_after" -lt "$min_attempt_budget" ]]; then
      echo "Release asset upload exhausted ${total_budget_seconds}s budget after ${elapsed_after}s (attempt ${attempt}/${max_attempts}): ${asset_name}" >&2
      return 1
    fi

    echo "Retrying release asset upload for ${asset_name} (${attempt}/${max_attempts})." >&2
    sleep "$backoff_seconds"
  done
}

if [[ $# -eq 1 ]]; then
  upload_single_asset "$1"
  exit 0
fi

pids=()
failed=0
for asset in "$@"; do
  upload_single_asset "$asset" &
  pids+=("$!")
  if [[ "${#pids[@]}" -ge "$upload_concurrency" ]]; then
    if ! wait "${pids[0]}"; then
      failed=1
    fi
    if [[ "${#pids[@]}" -gt 1 ]]; then
      pids=("${pids[@]:1}")
    else
      pids=()
    fi
  fi
done

if [[ "${#pids[@]}" -gt 0 ]]; then
  for pid in "${pids[@]}"; do
    if ! wait "$pid"; then
      failed=1
    fi
  done
fi

[[ "$failed" -eq 0 ]]
