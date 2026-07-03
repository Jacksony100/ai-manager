import { createReadStream } from 'node:fs';
import { JSONParser } from '@streamparser/json';
import { detectOwner, normalizeTelegramText } from './telegramParser';
import { redactText, type RedactLevel } from './redaction';

/**
 * Streaming ingest for large Telegram JSON exports (`result.json`). Instead of
 * readFileSync + JSON.parse (which needs ~1-2 GB for a 200 MB file), this walks
 * the file in chunks and only materializes one message at a time, keeping just a
 * bounded recent window of the owner's (the owner's) messages for KB distillation.
 * Memory stays roughly constant regardless of file size.
 */

export interface StreamedImport {
  chats: number;
  messages: number;
  ownerMessages: number;
  contactMessages: number;
  /** Redacted, most-recent owner messages, bounded to ~windowChars total. */
  ownerTexts: string[];
}

function isMessageObject(value: Record<string, unknown>): boolean {
  return 'text' in value || 'from' in value || 'type' in value || 'date' in value;
}

function isPersonalInfo(value: Record<string, unknown>): boolean {
  return ('first_name' in value || 'last_name' in value) && !isMessageObject(value);
}

export async function streamOwnerMessagesFromJson(
  filePath: string,
  ownerAliases: string[],
  redactLevel: RedactLevel,
  opts: { windowChars?: number } = {},
): Promise<StreamedImport> {
  const windowMax = opts.windowChars ?? 80_000;
  const aliases = [...ownerAliases];
  const result: StreamedImport = {
    chats: 0,
    messages: 0,
    ownerMessages: 0,
    contactMessages: 0,
    ownerTexts: [],
  };
  let windowChars = 0;

  const pushOwner = (redacted: string): void => {
    if (!redacted) return;
    result.ownerTexts.push(redacted);
    windowChars += redacted.length + 1;
    // Keep only the most recent ~windowMax chars — drop from the front.
    while (windowChars > windowMax && result.ownerTexts.length > 1) {
      const dropped = result.ownerTexts.shift();
      windowChars -= (dropped?.length ?? 0) + 1;
    }
  };

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const done = (err?: unknown): void => {
      if (settled) return;
      settled = true;
      if (err) reject(err instanceof Error ? err : new Error(String(err)));
      else resolve();
    };

    const parser = new JSONParser({
      paths: [
        '$.personal_information',
        '$.name',
        '$.chats.list.*.name',
        '$.messages.*',
        '$.chats.list.*.messages.*',
      ],
    });

    parser.onValue = (info: { value?: unknown }) => {
      const value = info.value;
      if (typeof value === 'string') {
        // A chat name (or single-chat root name) → one more chat.
        result.chats += 1;
        return;
      }
      if (!value || typeof value !== 'object') return;
      const obj = value as Record<string, unknown>;

      if (isPersonalInfo(obj)) {
        const hint = [obj.first_name, obj.last_name].filter(Boolean).join(' ').trim();
        if (hint && !aliases.includes(hint)) aliases.push(hint);
        return;
      }

      // Message object.
      if (obj.type && obj.type !== 'message') return; // skip service events
      const text = normalizeTelegramText(obj.text);
      if (!text) return; // skip stickers/media without caption
      result.messages += 1;
      const from = typeof obj.from === 'string' ? obj.from : null;
      if (detectOwner(from, aliases)) {
        result.ownerMessages += 1;
        pushOwner(redactText(text, redactLevel).text);
      } else {
        result.contactMessages += 1;
      }
    };
    parser.onError = (err: unknown) => done(err);
    parser.onEnd = () => done();

    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => {
      try {
        parser.write(chunk as Buffer);
      } catch (error) {
        stream.destroy();
        done(error);
      }
    });
    stream.on('error', (error) => done(error));
    // onEnd fires when the top-level JSON completes; this is a fallback for a
    // stream that ends without a well-formed close (treated as parse error).
    stream.on('close', () => {
      if (!settled) done(new Error('Файл оборвался или это не полный JSON-экспорт'));
    });
  });

  return result;
}
