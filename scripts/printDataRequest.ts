/** Prints the exact data checklist you need before a live E2E run. */
function main(): void {
  console.log(`
AI MANAGER — LIVE TEST DATA REQUEST
===================================

Секреты НЕ вставлять в чат. Впиши их только локально в .env.local:
- TELEGRAM_BOT_TOKEN
- TELEGRAM_WEBHOOK_SECRET
- OPENAI_API_KEY
- YOOKASSA_SECRET_KEY, если PAYMENTS_MODE=yookassa
- ADMIN_API_TOKEN, если используешь REST admin endpoints

Несекретные данные, которые нужно подготовить:
- Путь проекта на диске: C:/Projects/AI Manager или другой
- Shell: PowerShell / CMD / Git Bash / WSL / macOS / Linux
- Backend port: обычно 3000
- PUBLIC_BASE_URL: публичный HTTPS tunnel/domain, например https://xxxx.trycloudflare.com
- Webhook URL: PUBLIC_BASE_URL + /telegram/webhook
- ADMIN_CHAT_ID: chat id админ-чата менеджера
- Telegram username реального аккаунта менеджера
- Тестовый Telegram аккаунт, который будет писать в аккаунт менеджера
- Подключён ли Telegram Business / Chat Automation: да/нет
- PAYMENTS_MODE для первого теста: mock
- STYLE_MEMORY_ENABLED для первого теста: false
- BOT_DELAY_MODE для первого теста: instant

Минимальный .env.local для первого теста:

NODE_ENV=development
PORT=3000
PUBLIC_BASE_URL=https://YOUR-TUNNEL-URL
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/account_agent
REDIS_URL=redis://localhost:6379
TELEGRAM_BOT_TOKEN=PASTE_LOCALLY_ONLY
TELEGRAM_WEBHOOK_SECRET=generate-long-random-string
ADMIN_CHAT_ID=PASTE_ADMIN_CHAT_ID
OPENAI_API_KEY=PASTE_LOCALLY_ONLY
OPENAI_BASE_URL=https://api.openai.com/v1
OPENAI_MODEL=gpt-4o-mini
PAYMENTS_MODE=mock
YOOKASSA_RETURN_URL=https://YOUR-TUNNEL-URL/payment-return
BOT_DELAY_MODE=instant
STYLE_MEMORY_ENABLED=false

После заполнения:
1. npm run setup:doctor
2. docker compose up -d
3. npx prisma migrate deploy
4. npm run e2e:simulate
5. npm run dev
6. npm run telegram:set-webhook
7. npm run telegram:webhook-info
`);
}

main();
