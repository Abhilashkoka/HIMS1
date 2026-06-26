#!/usr/bin/env bash
#
# Report the rolling HIMS dist cache hit-rate over recent main-branch runs of
# the "HIMS – test suites" workflow so maintainers can see slow drift — e.g.
# the cache silently degrading from ~90% to ~30% hit-rate over a month.
#
# The per-PR `detect-stale-cache-key.sh` check catches one-off suspicious
# misses, but it can't reveal a gradual decline. This script samples the
# `::notice title=HIMS dist cache::HIT|MISS` log lines emitted by
# `.github/actions/hims-build/action.yml` across recent completed runs and
# computes the hit-rate for a short window (default 7 days) and a long window
# (default 30 days).
#
# Output:
#   * A GitHub job-summary table (always — the guaranteed-visible output).
#   * An upserted entry in a committed JSON ledger (HISTORY_FILE) so the trend
#     accumulates across nightly runs and a month of drift is browsable.
#   * A ::warning:: annotation when the short-window hit-rate falls below
#     WARN_BELOW (so a drop is noticed), reusing the repo's existing idiom.
#
# Requires: gh (authenticated via GH_TOKEN) and jq — both preinstalled on the
# GitHub-hosted ubuntu-latest runner.
#
# Env (all optional, sensible defaults):
#   WORKFLOW_FILE  workflow to sample            (default hims-tests.yml)
#   BRANCH         branch whose runs we sample   (default main)
#   RUN_LIMIT      max recent runs to scan       (default 300)
#   SHORT_DAYS     short rolling window in days  (default 7)
#   LONG_DAYS      long rolling window in days   (default 30)
#   WARN_BELOW     warn if short-window rate <   (default 50, in percent)
#   HISTORY_FILE   committed JSON ledger path    (default .github/hims-cache-hit-rate-history.json)
#
set -euo pipefail

WORKFLOW_FILE="${WORKFLOW_FILE:-hims-tests.yml}"
BRANCH="${BRANCH:-main}"
RUN_LIMIT="${RUN_LIMIT:-300}"
SHORT_DAYS="${SHORT_DAYS:-7}"
LONG_DAYS="${LONG_DAYS:-30}"
WARN_BELOW="${WARN_BELOW:-50}"
HISTORY_FILE="${HISTORY_FILE:-.github/hims-cache-hit-rate-history.json}"
SUMMARY_FILE="${GITHUB_STEP_SUMMARY:-/dev/stdout}"

now=$(date -u +%s)
cutoff_short=$(( now - SHORT_DAYS * 86400 ))
cutoff_long=$(( now - LONG_DAYS * 86400 ))

echo "Sampling up to ${RUN_LIMIT} recent '${BRANCH}' runs of ${WORKFLOW_FILE} (windows: ${SHORT_DAYS}d / ${LONG_DAYS}d)…"

runs_json=$(gh run list \
  --workflow "$WORKFLOW_FILE" \
  --branch "$BRANCH" \
  --limit "$RUN_LIMIT" \
  --json databaseId,createdAt,status,conclusion)

# Keep only completed runs that started within the LONG window. Emit
# "<id>\t<epoch>" lines, newest first is irrelevant — we bucket by timestamp.
mapfile -t runs < <(
  echo "$runs_json" | jq -r --argjson cutoff "$cutoff_long" '
    .[]
    | select(.status == "completed")
    | (.createdAt | fromdateiso8601) as $t
    | select($t >= $cutoff)
    | "\(.databaseId)\t\($t)"'
)

echo "Found ${#runs[@]} completed run(s) within the ${LONG_DAYS}-day window."

hit_short=0; miss_short=0; hit_long=0; miss_long=0

for line in "${runs[@]}"; do
  [ -z "$line" ] && continue
  id="${line%%$'\t'*}"
  t="${line##*$'\t'}"

  # Pull the run log and classify by the build action's notice line. A run
  # that failed before the build step emits neither line — skip it (it's
  # neither a hit nor a miss of the dist cache).
  log=$(gh run view "$id" --log 2>/dev/null || true)
  if grep -q 'HIMS dist cache::HIT' <<<"$log"; then
    result=HIT
  elif grep -q 'HIMS dist cache::MISS' <<<"$log"; then
    result=MISS
  else
    echo "  run ${id}: no HIMS dist cache notice — skipping"
    continue
  fi

  if [ "$result" = HIT ]; then
    hit_long=$((hit_long + 1))
    [ "$t" -ge "$cutoff_short" ] && hit_short=$((hit_short + 1))
  else
    miss_long=$((miss_long + 1))
    [ "$t" -ge "$cutoff_short" ] && miss_short=$((miss_short + 1))
  fi
  echo "  run ${id}: ${result}"
done

total_short=$((hit_short + miss_short))
total_long=$((hit_long + miss_long))

# rate "<hits> <total>" -> percentage string with one decimal, or "n/a".
rate() {
  awk -v h="$1" -v t="$2" 'BEGIN { if (t == 0) print "n/a"; else printf "%.1f", (h / t) * 100 }'
}
rate_short=$(rate "$hit_short" "$total_short")
rate_long=$(rate "$hit_long" "$total_long")

# Display form: "n/a" stays bare, a number gets a trailing percent sign.
disp() { [ "$1" = "n/a" ] && echo "n/a" || echo "$1%"; }
disp_short=$(disp "$rate_short")
disp_long=$(disp "$rate_long")

# ---------------------------------------------------------------------------
# Job summary (always emitted — the guaranteed-visible output).
# ---------------------------------------------------------------------------
{
  echo "## HIMS dist cache hit-rate"
  echo ""
  echo "Sampled completed **${BRANCH}**-branch runs of \`${WORKFLOW_FILE}\` (\"HIMS – test suites\")."
  echo "Source: the \`::notice title=HIMS dist cache::HIT|MISS\` line from \`.github/actions/hims-build/action.yml\`."
  echo ""
  echo "| Window | Hits | Misses | Total | Hit-rate |"
  echo "| --- | ---: | ---: | ---: | ---: |"
  echo "| Last ${SHORT_DAYS} days | ${hit_short} | ${miss_short} | ${total_short} | ${disp_short} |"
  echo "| Last ${LONG_DAYS} days | ${hit_long} | ${miss_long} | ${total_long} | ${disp_long} |"
  echo ""
  if [ "$total_long" -eq 0 ]; then
    echo "_No runs with a HIMS dist cache notice were found in the window — nothing to report._"
  fi
} >> "$SUMMARY_FILE"

# ---------------------------------------------------------------------------
# Append/upsert today's snapshot into the committed JSON ledger so the trend
# accumulates over time. Keyed by UTC date; a re-run on the same day overwrites
# that day's entry (latest wins). Stays sorted oldest→newest for easy reading.
# ---------------------------------------------------------------------------
today=$(date -u +%F)
generated_at=$(date -u +%FT%TZ)
[ -f "$HISTORY_FILE" ] || echo '[]' > "$HISTORY_FILE"

entry=$(jq -n \
  --arg date "$today" \
  --arg gen "$generated_at" \
  --arg branch "$BRANCH" \
  --argjson sd "$SHORT_DAYS" \
  --argjson ld "$LONG_DAYS" \
  --argjson hs "$hit_short" --argjson ms "$miss_short" \
  --argjson hl "$hit_long" --argjson ml "$miss_long" '
  def window(h; m; days):
    { days: days, hits: h, misses: m, total: (h + m),
      hitRatePct: (if (h + m) > 0 then ((h / (h + m) * 1000 | round) / 10) else null end) };
  { date: $date, generatedAt: $gen, branch: $branch,
    short: window($hs; $ms; $sd),
    long:  window($hl; $ml; $ld) }')

tmp=$(mktemp)
jq --argjson e "$entry" 'map(select(.date != $e.date)) + [$e] | sort_by(.date)' \
  "$HISTORY_FILE" > "$tmp"
mv "$tmp" "$HISTORY_FILE"
echo "Recorded ${today} snapshot in ${HISTORY_FILE}."

# ---------------------------------------------------------------------------
# Warn (annotation) when the short window has data and has dropped below the
# threshold — this is the signal maintainers should act on.
# ---------------------------------------------------------------------------
if [ "$total_short" -gt 0 ] && [ "$rate_short" != "n/a" ]; then
  below=$(awk -v r="$rate_short" -v w="$WARN_BELOW" 'BEGIN { print (r < w) ? "1" : "0" }')
  if [ "$below" = "1" ]; then
    echo "::warning title=HIMS dist cache hit-rate low::The HIMS dist cache hit-rate over the last ${SHORT_DAYS} days is ${rate_short}% (${hit_short}/${total_short}), below the ${WARN_BELOW}% threshold. The build cache may be degrading — review the keyed glob list in .github/actions/hims-build/action.yml for drift."
  fi
fi

echo "Done. ${SHORT_DAYS}d: ${rate_short}% (${hit_short}/${total_short}) | ${LONG_DAYS}d: ${rate_long}% (${hit_long}/${total_long})"
