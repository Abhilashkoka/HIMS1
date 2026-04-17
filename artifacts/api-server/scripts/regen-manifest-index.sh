#!/usr/bin/env bash
# Regenerates artifacts/api-server/src/rbac/manifests/index.ts.
# Run this after adding or removing a *.manifest.ts file in that directory.
# The static index is required so esbuild bundles all manifests into dist/.
set -euo pipefail
cd "$(dirname "$0")/.."
DIR=src/rbac/manifests
{
  echo "// AUTO-GENERATED INDEX — re-run \`bash artifacts/api-server/scripts/regen-manifest-index.sh\`"
  echo "// after adding or removing a *.manifest.ts file in this directory."
  echo "// This static index is required so the bundler (esbuild) includes the"
  echo "// manifest files in the production build. Runtime fs scanning will not work."
  echo ""
  echo 'import type { RbacManifest } from "../auto-register";'
  echo ""
  for f in "$DIR"/*.manifest.ts; do
    name=$(basename "$f" .manifest.ts)
    echo "import ${name} from \"./${name}.manifest\";"
  done
  echo ""
  echo "export const ALL_MANIFESTS: RbacManifest[] = ["
  for f in "$DIR"/*.manifest.ts; do
    name=$(basename "$f" .manifest.ts)
    echo "  ${name},"
  done
  echo "];"
} > "$DIR/index.ts"
echo "Wrote $DIR/index.ts ($(ls -1 "$DIR"/*.manifest.ts | wc -l) manifests)"
