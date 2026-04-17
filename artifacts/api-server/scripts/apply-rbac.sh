#!/bin/bash
# apply-rbac.sh
# ----------------------------------------------------------------------------
# Apply requireRbac() guards to all unprotected route files in the API server.
#
# What it does:
#   1. Iterates every file in artifacts/api-server/src/routes/*.ts
#   2. Skips public/internal files (auth, health, ai-hub, etc.) and files
#      already managed (rbac.ts, files already using requireRbac).
#      To re-enable processing of an already-protected file, pass --force.
#   3. Adds the requireRbac import if missing.
#   4. For each router.<METHOD>(path, ...) line:
#        - if a requireRbac call already exists on the line, skip it
#        - if requireAuth is present, inject requireRbac after it
#        - otherwise inject "requireAuth, requireRbac(...)" before the handler
#      Action is chosen by HTTP method:
#        GET   -> "view"
#        POST  -> "create"
#        PUT   -> "edit"
#        PATCH -> "edit"
#        DELETE-> "void"
#   5. Module/screen for each file is taken from the FILE_MAP table below.
#
# Usage:
#   bash artifacts/api-server/scripts/apply-rbac.sh           # dry-run preview
#   bash artifacts/api-server/scripts/apply-rbac.sh --apply   # actually edit files
#   bash artifacts/api-server/scripts/apply-rbac.sh --apply --force  # re-process even files already using requireRbac
#
# Idempotent: re-running on an already-protected file is a no-op (skipped
# unless --force).  Adding new files to FILE_MAP is the normal way to extend.
# ----------------------------------------------------------------------------
set -euo pipefail

ROUTES_DIR="$(cd "$(dirname "$0")/.." && pwd)/src/routes"
APPLY=0
FORCE=0
for arg in "$@"; do
  case "$arg" in
    --apply) APPLY=1 ;;
    --force) FORCE=1 ;;
    *) echo "Unknown arg: $arg"; exit 2 ;;
  esac
done

# Files that should NOT receive automated guards.
# - auth.ts: login/refresh/logout are public or use their own session checks
# - health.ts: liveness probe, public
# - rbac.ts: already protected via isAdmin helper
# - index.ts: just mounts routers, no routes
# - ai-hub.ts / ai.ts: internal proxy/health endpoints
# - notifications.ts: push subscription endpoints called pre-login
SKIP_FILES=(
  "auth.ts" "health.ts" "rbac.ts" "index.ts"
  "ai-hub.ts" "ai.ts" "notifications.ts"
  # Vendor portal uses its own JWT auth (vendor-auth middleware), not staff RBAC.
  "vendor-portal.ts"
  # Cross-functional reference data used by many roles; gated only by requireAuth.
  "departments.ts" "doctors.ts"
)

# File -> "module|screen" mapping.  screen may be "null".
# Add new files here and re-run the script with --apply.
declare -A FILE_MAP=(
  # OPD
  ["appointments.ts"]="opd|null"
  ["opd-queue.ts"]="opd|null"
  ["opd-appointments.ts"]="opd|null"
  ["patients.ts"]="opd|null"
  ["abha.ts"]="opd|null"
  ["prescriptions.ts"]="opd|null"
  # IPD
  ["ipd.ts"]="ipd|null"
  ["ipd-advance-deposits.ts"]="ipd|null"
  ["operation-theater.ts"]="ipd|null"
  ["blood-bank.ts"]="ipd|null"
  ["cases.ts"]="ipd|null"
  # Pharmacy
  ["pharmacy.ts"]="pharmacy|null"
  ["pharmacy-abdm.ts"]="pharmacy|null"
  ["pharmacy-ade.ts"]="pharmacy|null"
  ["pharmacy-billing.ts"]="pharmacy|null"
  ["pharmacy-branches.ts"]="pharmacy|null"
  ["pharmacy-buffer.ts"]="pharmacy|null"
  ["pharmacy-compounding.ts"]="pharmacy|null"
  ["pharmacy-counselling.ts"]="pharmacy|null"
  ["pharmacy-crash-cart.ts"]="pharmacy|null"
  ["pharmacy-formulary.ts"]="pharmacy|null"
  ["pharmacy-high-alert.ts"]="pharmacy|null"
  ["pharmacy-integrations.ts"]="pharmacy|null"
  ["pharmacy-inventory.ts"]="pharmacy|null"
  ["pharmacy-lasa.ts"]="pharmacy|null"
  ["pharmacy-med-recon.ts"]="pharmacy|null"
  ["pharmacy-pvgi.ts"]="pharmacy|null"
  ["pharmacy-reports.ts"]="pharmacy|null"
  ["pharmacy-returns.ts"]="pharmacy|null"
  ["pharmacy-udd.ts"]="pharmacy|null"
  ["pharmacy-vial-tracking.ts"]="pharmacy|null"
  # Inventory
  ["inventory-ai.ts"]="inventory|null"
  ["vendor-portal.ts"]="inventory|null"
  # Lab
  ["pathology.ts"]="lab|null"
  ["lab-reports.ts"]="lab|null"
  # Radiology
  ["radiology.ts"]="radiology|null"
  # Finance / Billing
  ["billing.ts"]="billing|null"
  ["finance.ts"]="finance|null"
  ["budget.ts"]="finance|null"
  ["tpa-integration.ts"]="billing|billing_tpa"
  # HR
  ["hr.ts"]="hr|null"
  ["doctors.ts"]="hr|null"
  ["departments.ts"]="hr|null"
  # Dashboard
  ["dashboard.ts"]="dashboard|null"
  ["dashboard-mgmt.ts"]="dashboard|null"
  # Referral
  ["referral.ts"]="referral|null"
  # Admin
  ["settings.ts"]="admin|null"
)

action_for_method() {
  case "$1" in
    get) echo "view" ;;
    post) echo "create" ;;
    put|patch) echo "edit" ;;
    delete) echo "void" ;;
  esac
}

# Path-pattern overrides for business actions.  After the script does the
# baseline method->action mapping, this re-maps specific endpoints based on
# the verb in the URL itself (e.g. POST /.../approve uses the "approve" action,
# not the default "create").  The override is best-effort regex over the
# existing requireRbac call on the same line.
apply_path_overrides() {
  local f="$1"
  local mod="$2" SCR="$3"
  # /approve, /reapprove, /post, /close -> approve
  sed -i -E "s#(router\.(post|put|patch)\(\"[^\"]*/(approve|reapprove|post|close)\"[^,]*),[[:space:]]*requireAuth,[[:space:]]*requireRbac\((\"$mod\",$SCR,null,)\"create\"\)#\1, requireAuth, requireRbac(\4\"approve\")#g" "$f"
  # /reject -> reject
  sed -i -E "s#(router\.(post|put|patch)\(\"[^\"]*/reject\"[^,]*),[[:space:]]*requireAuth,[[:space:]]*requireRbac\((\"$mod\",$SCR,null,)\"create\"\)#\1, requireAuth, requireRbac(\3\"reject\")#g" "$f"
  # /disburse -> disburse
  sed -i -E "s#(router\.(post|put|patch)\(\"[^\"]*/disburse\"[^,]*),[[:space:]]*requireAuth,[[:space:]]*requireRbac\((\"$mod\",$SCR,null,)\"create\"\)#\1, requireAuth, requireRbac(\3\"disburse\")#g" "$f"
  # /assign -> assign
  sed -i -E "s#(router\.(post|put|patch)\(\"[^\"]*/assign\"[^,]*),[[:space:]]*requireAuth,[[:space:]]*requireRbac\((\"$mod\",$SCR,null,)\"create\"\)#\1, requireAuth, requireRbac(\3\"assign\")#g" "$f"
  # /export, /print on GET -> export
  sed -i -E "s#(router\.get\(\"[^\"]*/(export|print)\"[^,]*),[[:space:]]*requireAuth,[[:space:]]*requireRbac\((\"$mod\",$SCR,null,)\"view\"\)#\1, requireAuth, requireRbac(\3\"export\")#g" "$f"
  # /import on POST -> import
  sed -i -E "s#(router\.post\(\"[^\"]*/import\"[^,]*),[[:space:]]*requireAuth,[[:space:]]*requireRbac\((\"$mod\",$SCR,null,)\"create\"\)#\1, requireAuth, requireRbac(\3\"import\")#g" "$f"
}

is_skipped() {
  local fname="$1"
  for s in "${SKIP_FILES[@]}"; do [ "$s" = "$fname" ] && return 0; done
  return 1
}

process_file() {
  local f="$1"
  local fname; fname=$(basename "$f")
  if is_skipped "$fname"; then echo "  [skip:public]  $fname"; return; fi
  if [ -z "${FILE_MAP[$fname]+x}" ]; then echo "  [skip:unmapped] $fname"; return; fi
  if [ "$FORCE" -eq 0 ] && grep -q 'requireRbac(' "$f"; then
    echo "  [skip:done]   $fname"; return
  fi

  IFS='|' read -r mod scr <<< "${FILE_MAP[$fname]}"
  local SCR; if [ "$scr" = "null" ]; then SCR="null"; else SCR="\"$scr\""; fi

  if [ "$APPLY" -eq 0 ]; then
    echo "  [DRY-RUN]     $fname  ->  module=$mod  screen=$scr"
    return
  fi

  # 1) Add requireRbac import if missing.
  if ! grep -q 'from "../middleware/require-permission"' "$f"; then
    if grep -q 'from "../middleware/auth"' "$f"; then
      sed -i '0,/from "..\/middleware\/auth"/{s|from "../middleware/auth";|from "../middleware/auth";\nimport { requireRbac } from "../middleware/require-permission";|}' "$f"
    else
      # No auth import yet; add both.
      sed -i '1i import { requireAuth } from "../middleware/auth";\nimport { requireRbac } from "../middleware/require-permission";' "$f"
    fi
  fi

  # 2) For routes already having requireAuth but no requireRbac, inject after requireAuth.
  for METHOD in get post put patch delete; do
    ACTION=$(action_for_method "$METHOD")
    sed -i -E "/requireRbac\(/!{
      s#(router\.${METHOD}\(\"[^\"]+\"),[[:space:]]*requireAuth,#\1, requireAuth, requireRbac(\"$mod\",$SCR,null,\"$ACTION\"),#g
    }" "$f"
  done

  # 3) For routes with no middleware (just `(path, async`), inject both.
  for METHOD in get post put patch delete; do
    ACTION=$(action_for_method "$METHOD")
    sed -i -E "/requireRbac\(/!{
      s#(router\.${METHOD}\(\"[^\"]+\"),[[:space:]]*async\b#\1, requireAuth, requireRbac(\"$mod\",$SCR,null,\"$ACTION\"), async#g
    }" "$f"
  done

  # 4) Routes with `(path, (req, res)` arrow-style without async also get covered.
  for METHOD in get post put patch delete; do
    ACTION=$(action_for_method "$METHOD")
    sed -i -E "/requireRbac\(/!{
      s#(router\.${METHOD}\(\"[^\"]+\"),[[:space:]]*\((req|_req|request)#\1, requireAuth, requireRbac(\"$mod\",$SCR,null,\"$ACTION\"), (\2#g
    }" "$f"
  done

  # 5) Re-map verbs in the URL to business actions (approve, reject, disburse, ...).
  apply_path_overrides "$f" "$mod" "$SCR"

  echo "  [APPLIED]     $fname"
}

cd "$ROUTES_DIR"

mode_label="DRY-RUN (use --apply to write changes)"
[ "$APPLY" -eq 1 ] && mode_label="APPLY mode"
[ "$FORCE" -eq 1 ] && mode_label="$mode_label, FORCE on"
echo "apply-rbac.sh — $mode_label"
echo "Routes dir: $ROUTES_DIR"
echo

for f in *.ts; do process_file "$f"; done

echo
echo "Done."
