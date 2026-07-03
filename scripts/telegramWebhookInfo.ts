/** Shows Telegram webhook info without printing the bot token. */
import { telegramClient } from '../src/telegram/telegramClient';

async function main(): Promise<void> {
  const info = await telegramClient.getWebhookInfo();
  console.log(JSON.stringify({
    url: info.url ?? '',
    pending_update_count: info.pending_update_count ?? 0,
    last_error_date: info.last_error_date ?? null,
    last_error_message: info.last_error_message ?? '',
    max_connections: info.max_connections ?? null,
    allowed_updates: info.allowed_updates ?? [],
  }, null, 2));

  if (!info.url) {
    console.log('\nWebhook is not set. Next: npm run telegram:set-webhook');
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
