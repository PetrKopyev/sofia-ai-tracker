#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
supabase=~/.local/bin/supabase
deno=~/.local/bin/deno

set -a; . ./.env; set +a
for name in TELEGRAM_WEBHOOK_SECRET CRON_SECRET; do
  if [ -z "${!name:-}" ]; then
    [ -n "$(tail -c1 .env)" ] && echo >> .env
    echo "$name=$(openssl rand -hex 32)" >> .env
    echo "сгенерирован $name"
  fi
done
set -a; . ./.env; set +a

secrets=$(mktemp)
trap 'rm -f "$secrets"' EXIT
chmod 600 "$secrets"
cat > "$secrets" <<ENV
TELEGRAM_BOT_TOKEN=$TELEGRAM_BOT_TOKEN
TELEGRAM_WEBHOOK_SECRET=$TELEGRAM_WEBHOOK_SECRET
YANDEX_API_KEY=$YANDEX_API_KEY
YANDEX_FOLDER_ID=$YANDEX_FOLDER_ID
CRON_SECRET=$CRON_SECRET
LLM_PROVIDER=yandex
PAGES_ORIGIN=https://petrkopyev.github.io
ENV
"$supabase" secrets set --env-file "$secrets" --project-ref "$SUPABASE_PROJECT_REF" --yes > /dev/null
rm -f "$secrets"
echo "секреты функций обновлены"

"$deno" run -A scripts/migrate.ts
"$deno" run --allow-read --allow-write scripts/build-reports.ts
"$deno" run -A scripts/upsert-reports.ts

vault_upsert() {
  printf 'do $v$ declare sid uuid; begin select id into sid from vault.secrets where name = %s; if sid is null then perform vault.create_secret(%s, %s); else perform vault.update_secret(sid, %s); end if; end $v$;' \
    "'$1'" "'$2'" "'$1'" "'$2'"
}
scripts/sql.sh "$(vault_upsert cron_secret "$CRON_SECRET")" > /dev/null
scripts/sql.sh "$(vault_upsert checkin_url "https://$SUPABASE_PROJECT_REF.supabase.co/functions/v1/checkin-tick")" > /dev/null
echo "секреты Vault обновлены"
