#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; . ./.env; set +a
api="https://api.telegram.org/bot$TELEGRAM_BOT_TOKEN"
body=$(jq -n --arg url "https://$SUPABASE_PROJECT_REF.supabase.co/functions/v1/tg-webhook" --arg s "$TELEGRAM_WEBHOOK_SECRET" \
  '{url: $url, secret_token: $s, allowed_updates: ["message", "callback_query"], drop_pending_updates: true}')
curl -sS -X POST "$api/setWebhook" -H "Content-Type: application/json" -d "$body" | jq -c '{ok, description}'
commands='{"commands":[{"command":"start","description":"Начать"},{"command":"progress","description":"Мой прогресс"},{"command":"reset","description":"Выбрать другой отчёт"}]}'
curl -sS -X POST "$api/setMyCommands" -H "Content-Type: application/json" -d "$commands" | jq -c '{ok}'
curl -sS "$api/getWebhookInfo" | jq '.result | {url, pending_update_count, allowed_updates, last_error_message}'
