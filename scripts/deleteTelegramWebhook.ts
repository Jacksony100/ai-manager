/** Deletes Telegram webhook. Add --drop to drop pending updates. */
import { telegramClient } from '../src/telegram/telegramClient';

async function main(): Promise<void> {
  const drop = process.argv.includes('--drop');
  await telegramClient.deleteWebhook(drop);
  console.log(`Webhook deleted${drop ? ' with pending updates dropped' : ''}.`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
