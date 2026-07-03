import { telegramClient } from '../../telegram/telegramClient';
import { logger } from '../../utils/logger';
import { getAiSettings } from '../../settings/settingsService';
import { scheduleOutboundMessage } from '../../queues/messageQueue';
import { buildHumanizerConfig, planBriefAnalysisDelayMs } from '../humanizer';
import { receiveBriefDocument, type ReceiveBriefResult } from './briefService';

/**
 * Download a brief document a client sent in the Telegram chat and hand it to the
 * brief intake (spec §1.4). Mirrors telegramReceipt.ingestTelegramReceipt:
 * resolve the file, download the bytes, then parse + extract. Guarded by the
 * adapter so it only fires for an actual document attachment.
 */
export interface IngestTelegramBriefInput {
  leadId: string;
  conversationId: string;
  chatId: string;
  businessConnectionId: string;
  fileId: string;
  fileName: string;
  mime: string;
}

export interface IngestTelegramBriefDeps {
  prisma?: any;
  telegram?: Pick<typeof telegramClient, 'getFile' | 'downloadFile' | 'sendMessage' | 'sendDocument'>;
  receive?: typeof receiveBriefDocument;
}

export async function ingestTelegramBriefDocument(
  input: IngestTelegramBriefInput,
  deps: IngestTelegramBriefDeps = {},
): Promise<ReceiveBriefResult | null> {
  const telegram = deps.telegram ?? telegramClient;

  let buffer: Buffer;
  try {
    const file = await telegram.getFile(input.fileId);
    if (!file.file_path) return null;
    buffer = await telegram.downloadFile(file.file_path);
  } catch (error) {
    logger.warn({ err: error instanceof Error ? error.message : error }, 'brief download failed');
    return null;
  }

  // Two-step humanized brief flow (spec §19.2): the ack goes out inline (quick),
  // then the разбор is scheduled as a delayed, humanized brief_analysis job so it
  // arrives after a realistic "сейчас пробегусь по брифу" pause, chunked.
  const aiSettings = await getAiSettings().catch(() => null);
  const analysisDelayMs = planBriefAnalysisDelayMs(buildHumanizerConfig(aiSettings));
  const receive = deps.receive ?? receiveBriefDocument;

  return receive(
    {
      conversationId: input.conversationId,
      chatId: input.chatId,
      businessConnectionId: input.businessConnectionId,
      leadId: input.leadId,
      buffer,
      fileName: input.fileName,
      mime: input.mime,
    },
    {
      prisma: deps.prisma,
      telegram,
      // Let a scheduling failure REJECT so receiveBriefDocument falls back to an
      // inline send (never silently drop the разбор — review fix).
      scheduleAnalysis: async (text: string) => {
        await scheduleOutboundMessage({
          kind: 'fixed',
          purpose: 'brief_analysis',
          scenario: 'brief_docx_analysis',
          leadId: input.leadId,
          chatId: input.chatId,
          businessConnectionId: input.businessConnectionId,
          text,
          delayBucket: 'complex',
          customDelayMs: analysisDelayMs,
        });
      },
    },
  );
}
