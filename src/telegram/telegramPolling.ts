import { logger } from '../utils/logger';
import { telegramClient } from './telegramClient';
import { processTelegramUpdate } from './telegramWebhook';
import type { TelegramUpdate } from './telegram.types';

const ALLOWED_UPDATES = [
  'message',
  'business_connection',
  'business_message',
  'edited_business_message',
  'deleted_business_messages',
];

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Telegram long-polling loop (TELEGRAM_MODE=polling). The bot pulls updates via
 * getUpdates over the (proxied) outbound connection and feeds each into the same
 * processTelegramUpdate handler the webhook uses. This is the reliable transport
 * where inbound webhooks can't be delivered (e.g. a Russian host Telegram can't
 * reach). Returns a stop() to break the loop on shutdown.
 */
export function startTelegramPolling(): () => void {
  let running = true;
  let offset: number | undefined;

  const loop = async (): Promise<void> => {
    logger.info('telegram long-polling started');
    while (running) {
      try {
        const updates = await telegramClient.getUpdates({
          offset,
          timeout: 25,
          allowedUpdates: ALLOWED_UPDATES,
        });
        for (const update of updates as TelegramUpdate[]) {
          if (typeof update.update_id === 'number') offset = update.update_id + 1;
          try {
            await processTelegramUpdate(update);
          } catch (error) {
            logger.warn(
              { err: error instanceof Error ? error.message : error },
              'telegram update processing failed',
            );
          }
        }
      } catch (error) {
        if (!running) break;
        logger.warn(
          { err: error instanceof Error ? error.message : error },
          'getUpdates failed; retrying in 3s',
        );
        await sleep(3000);
      }
    }
    logger.info('telegram long-polling stopped');
  };

  void loop();
  return () => {
    running = false;
  };
}
