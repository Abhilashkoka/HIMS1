#!/usr/bin/env bash
#
# Detect a "suspicious" HIMS dist cache miss and (after debouncing) emit a
# GitHub Actions ::warning:: annotation when the keyed glob list has likely
# gone stale.
#
# A cache miss is "suspicious" when the cached `artifacts/hims/dist` bundle
# was NOT restored even though none of the files the cache key hashes changed
# between the two compared commits. That means either:
#   * a new build input isn't covered by the keyed globs (so the cache will
#     keep silently rebuilding / serving stale output), or
#   * the keyed globs are too broad (so the cache invalidates for no reason).
#
# Real caches legitimately get evicted/rotated, so a single suspicious miss is
# not enough signal. We persist a "consecutive suspicious miss" streak (in the
# file named by STREAK_FILE, which the caller restores/saves via actions/cache)
# and only warn once the streak reaches WARN_THRESHOLD.
#
# This logic is shared verbatim between the e2e job (hims-tests.yml) and the
# deploy/publish job (hims-deploy.yml) so the two stay in lockstep — the only
# differences between callers are the two commits they diff and the streak
# cache scope, both passed in via env.
#
# Required env:
#   CACHE_HIT     "true" when the dist cache was restored, anything else = miss
#   KEYED_PATHS   newline-separated glob patterns the cache key hashes
#   BASE_SHA      commit to diff FROM (PR base / push "before")
#   HEAD_SHA      commit to diff TO   (PR head / push "after")
#   STREAK_FILE   path to the persisted consecutive-miss counter file
# Optional env:
#   WARN_THRESHOLD  consecutive suspicious misses before warning (default 2)
#   CONTEXT_LABEL   human label for log/warning text (default "this run")
#
set -euo pipefail

: "${CACHE_HIT:?CACHE_HIT is required}"
: "${KEYED_PATHS:?KEYED_PATHS is required}"
: "${BASE_SHA:?BASE_SHA is required}"
: "${HEAD_SHA:?HEAD_SHA is required}"
: "${STREAK_FILE:?STREAK_FILE is required}"
WARN_THRESHOLD="${WARN_THRESHOLD:-2}"
CONTEXT_LABEL="${CONTEXT_LABEL:-this run}"

prev_streak=0
if [ -f "$STREAK_FILE" ]; then
  prev_streak=$(tr -d '[:space:]' < "$STREAK_FILE" || echo 0)
  [ -z "$prev_streak" ] && prev_streak=0
fi
echo "Previous consecutive-suspicious-miss streak for ${CONTEXT_LABEL}: ${prev_streak}"

# On a hit, reset the streak and stop.
if [ "$CACHE_HIT" = "true" ]; then
  echo "Cache HIT — resetting streak."
  echo 0 > "$STREAK_FILE"
  exit 0
fi

# A null base SHA (all zeros — e.g. the first push to a branch or a forced
# push with no common ancestor) means we can't meaningfully diff, so we can't
# call the miss suspicious. Reset and stop rather than emit a false warning.
if [ -z "${BASE_SHA//0/}" ]; then
  echo "Base SHA is null (${BASE_SHA}) — cannot diff, treating miss as expected. Resetting streak."
  echo 0 > "$STREAK_FILE"
  exit 0
fi

# On a miss, check whether any keyed input actually changed.
git fetch --no-tags --quiet origin "$BASE_SHA" "$HEAD_SHA" 2>/dev/null || true
changed_files=$(git diff --name-only "$BASE_SHA"..."$HEAD_SHA" || true)

echo "Files changed for ${CONTEXT_LABEL}:"
echo "$changed_files" | sed 's/^/  /'
echo "Cache-key path patterns:"
echo "$KEYED_PATHS" | sed 's/^/  /'

# Pure-bash glob matcher (extglob + `==`) so we don't need a third-party tool.
shopt -s extglob globstar nullglob
touched_keyed_input=false
while IFS= read -r file; do
  [ -z "$file" ] && continue
  while IFS= read -r pattern; do
    [ -z "$pattern" ] && continue
    # shellcheck disable=SC2053
    if [[ "$file" == $pattern ]]; then
      touched_keyed_input=true
      echo "  ✓ $file matches keyed pattern $pattern"
      break
    fi
  done <<< "$KEYED_PATHS"
  $touched_keyed_input && break
done <<< "$changed_files"

if [ "$touched_keyed_input" = "true" ]; then
  echo "Cache miss is expected — at least one keyed input changed. Resetting streak."
  echo 0 > "$STREAK_FILE"
  exit 0
fi

new_streak=$((prev_streak + 1))
echo "$new_streak" > "$STREAK_FILE"

if [ "$new_streak" -ge "$WARN_THRESHOLD" ]; then
  msg="HIMS dist cache MISSED on ${new_streak} consecutive runs of ${CONTEXT_LABEL} without any keyed input changing. The cache key in .github/actions/hims-build/action.yml is likely stale — either a new build input isn't covered by the keyed globs (so the cache will keep silently rebuilding) or the globs are too broad (so it invalidates on irrelevant changes). Please review and update the keyed glob list."
  echo "::warning title=HIMS dist cache may be stale::${msg}"
else
  echo "::notice title=HIMS dist cache::First suspicious miss for ${CONTEXT_LABEL} — not warning yet, but will warn if the next run also misses without touching keyed inputs."
fi
