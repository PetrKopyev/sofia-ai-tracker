#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; . ./.env; set +a
~/.local/bin/deno run --allow-read --allow-write scripts/build-reports.ts
~/.local/bin/deno run -A scripts/upsert-reports.ts
target=${1:-all}
if [ "$target" = all ]; then
  names=$(find supabase/functions -mindepth 1 -maxdepth 1 -type d ! -name '_*' -exec basename {} \; | sort)
else
  names=$target
fi
for name in $names; do
  ~/.local/bin/supabase functions deploy "$name" --project-ref "$SUPABASE_PROJECT_REF" --use-api --no-verify-jwt --yes
done
