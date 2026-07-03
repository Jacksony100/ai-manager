/**
 * Registers the Telegram webhook for Business/Profile Chat Automation updates.
 *
 * Usage:
 *   npm run telegram:set-webhook
 */
import { env } from '../src/config/env';
import { telegramClient } from '../src/telegram/telegramClient';

async function main(): Promise<void> {
  if (!env.TELEGRAM_BOT_TOKEN) {
    throw new Error('TELEGRAM_BOT_TOKEN is required');
  }

  const me = await telegramClient.getMe();
  console.log(`Bot: @${me.username ?? me.id}`);

  const url = `${env.PUBLIC_BASE_URL.replace(/\/$/, '')}/telegram/webhook`;
  await telegramClient.setWebhook(url, env.TELEGRAM_WEBHOOK_SECRET || undefined);
  console.log(`Webhook set: ${url}`);
  console.log(
    'Allowed updates: message, business_connection, business_message, edited_business_message, deleted_business_messages',
  );
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
