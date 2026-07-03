import { readFileSync } from 'node:fs';
import type { MessageDirection, ParsedChat, ParsedMessage, ParsedTelegramExport } from './types';
import { parseHtmlExport, parsePlainText } from './textFormats';
import { detectOwner } from './telegramParserShared';

export { detectOwner } from './telegramParserShared';

interface RawTelegramMessage {
  id?: number | string;
  type?: string;
  date?: string;
  date_unixtime?: string;
  from?: string;
  from_id?: string | number;
  actor?: string;
  text?: unknown;
  text_entities?: unknown;
}

interface RawTelegramChat {
  name?: string;
  title?: string;
  type?: string;
  id?: number | string;
  messages?: RawTelegramMessage[];
}

/**
 * Telegram `text` is either a plain string or an array of strings/entity
 * objects ({ type, text }). Normalize all shapes to a single string.
 */
export function normalizeTelegramText(text: unknown): string {
  if (typeof text === 'string') return text.trim();
  if (Array.isArray(text)) {
    return text
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object' && 'text' in part) {
          const value = (part as { text?: unknown }).text;
          return typeof value === 'string' ? value : '';
        }
        return '';
      })
      .join('')
      .trim();
  }
  return '';
}

function parseDate(message: RawTelegramMessage): Date | null {
  if (message.date_unixtime) {
    const seconds = Number(message.date_unixtime);
    if (Number.isFinite(seconds)) return new Date(seconds * 1000);
  }
  if (message.date) {
    const date = new Date(message.date);
    if (!Number.isNaN(date.getTime())) return date;
  }
  return null;
}

export function extractChats(exportJson: unknown): RawTelegramChat[] {
  if (!exportJson || typeof exportJson !== 'object') return [];
  const root = exportJson as Record<string, unknown>;

  // Full Telegram Desktop export: { chats: { list: [...] } }
  const chats = root.chats as { list?: RawTelegramChat[] } | RawTelegramChat[] | undefined;
  if (chats && !Array.isArray(chats) && Array.isArray(chats.list)) return chats.list;
  if (Array.isArray(chats)) return chats;

  // Single chat export: { name, type, id, messages: [...] }
  if (Array.isArray(root.messages)) return [root as RawTelegramChat];

  return [];
}

export function extractMessages(chat: RawTelegramChat, ownerAliases: string[]): ParsedMessage[] {
  const messages = Array.isArray(chat.messages) ? chat.messages : [];
  const result: ParsedMessage[] = [];

  for (const message of messages) {
    if (message.type && message.type !== 'message') continue; // drop service events
    const text = normalizeTelegramText(message.text);
    if (!text) continue; // drop stickers / media without caption

    const senderName = typeof message.from === 'string' ? message.from : null;
    const direction: MessageDirection = detectOwner(senderName, ownerAliases) ? 'owner' : 'contact';

    result.push({
      externalId: message.id !== undefined ? String(message.id) : null,
      direction,
      senderName,
      senderId: message.from_id !== undefined ? String(message.from_id) : null,
      text,
      date: parseDate(message),
    });
  }

  return result;
}

function toParsedChat(chat: RawTelegramChat, ownerAliases: string[]): ParsedChat {
  return {
    externalId: chat.id !== undefined ? String(chat.id) : null,
    title: chat.name ?? chat.title ?? null,
    type: chat.type ?? null,
    source: 'telegram_json',
    messages: extractMessages(chat, ownerAliases),
  };
}

export function parseTelegramJson(exportJson: unknown, ownerAliases: string[]): ParsedTelegramExport {
  const rawChats = extractChats(exportJson);
  const root = (exportJson ?? {}) as Record<string, unknown>;
  const personal = root.personal_information as { first_name?: string; last_name?: string } | undefined;
  const ownerNameHint = personal
    ? [personal.first_name, personal.last_name].filter(Boolean).join(' ').trim() || null
    : null;

  // A full export carries the account owner's real name in personal_information —
  // exactly the `from` value on their own messages — so use it as an implicit
  // alias. This makes a full export self-identify the owner without --owner.
  const effectiveAliases = ownerNameHint ? [...ownerAliases, ownerNameHint] : ownerAliases;

  return {
    source: 'telegram_json',
    ownerNameHint,
    chats: rawChats.map((chat) => toParsedChat(chat, effectiveAliases)),
  };
}

/**
 * Read and parse a Telegram export from disk. JSON is preferred; HTML and
 * plain .txt/.md are best-effort fallbacks.
 */
export function parseTelegramExport(inputPath: string, ownerAliases: string[]): ParsedTelegramExport {
  const content = readFileSync(inputPath, 'utf8');
  const lower = inputPath.toLowerCase();

  if (lower.endsWith('.json') || content.trimStart().startsWith('{')) {
    return parseTelegramJson(JSON.parse(content), ownerAliases);
  }

  if (lower.endsWith('.html') || lower.endsWith('.htm') || /<html|class="message/i.test(content)) {
    return { source: 'telegram_html', ownerNameHint: null, chats: parseHtmlExport(content, ownerAliases) };
  }

  return { source: 'text', ownerNameHint: null, chats: [parsePlainText(content, ownerAliases)] };
}
