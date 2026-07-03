import type { MessageDirection, ParsedChat, ParsedMessage } from './types';
import { detectOwner } from './telegramParserShared';

/**
 * Best-effort parser for Telegram Desktop HTML exports. Telegram wraps each
 * message in `<div class="message ...">` with a `<div class="from_name">` and a
 * `<div class="text">`. Joined ("default-joined") messages omit from_name and
 * inherit the previous sender. No DOM library is available, so we use regex.
 */
export function parseHtmlExport(html: string, ownerAliases: string[]): ParsedChat[] {
  const messages: ParsedMessage[] = [];
  const fromRegex = /<div class="from_name"[^>]*>([\s\S]*?)<\/div>/i;
  const textRegex = /<div class="text"[^>]*>([\s\S]*?)<\/div>/i;

  // Slice between message-block start indices instead of a non-greedy body with
  // an end-anchored lookahead (which truncated the final block's text).
  const startRegex = /<div class="message[^"]*"[^>]*>/gi;
  const starts: number[] = [];
  let startMatch: RegExpExecArray | null;
  while ((startMatch = startRegex.exec(html)) !== null) starts.push(startMatch.index);

  let lastSender: string | null = null;
  for (let i = 0; i < starts.length; i += 1) {
    const block = html.slice(starts[i], i + 1 < starts.length ? starts[i + 1] : html.length);
    const fromMatch = block.match(fromRegex);
    if (fromMatch) lastSender = stripHtml(fromMatch[1]);
    const textMatch = block.match(textRegex);
    if (!textMatch) continue;
    const text = stripHtml(textMatch[1]);
    if (!text) continue;

    const direction: MessageDirection = detectOwner(lastSender, ownerAliases) ? 'owner' : 'contact';
    messages.push({
      externalId: null,
      direction,
      senderName: lastSender,
      senderId: null,
      text,
      date: null,
    });
  }

  return [{ externalId: null, title: null, type: 'html', source: 'telegram_html', messages }];
}

/**
 * Plain .txt/.md fallback. Recognizes "Name: message" lines; everything else is
 * appended to the previous message.
 */
export function parsePlainText(content: string, ownerAliases: string[]): ParsedChat {
  const messages: ParsedMessage[] = [];
  const lineRegex = /^\s*([^:\n]{1,40}):\s*(.+)$/;

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (!line.trim()) continue;
    const match = line.match(lineRegex);
    if (match) {
      const senderName = match[1].trim();
      const direction: MessageDirection = detectOwner(senderName, ownerAliases) ? 'owner' : 'contact';
      messages.push({
        externalId: null,
        direction,
        senderName,
        senderId: null,
        text: match[2].trim(),
        date: null,
      });
    } else if (messages.length > 0) {
      messages[messages.length - 1].text += `\n${line.trim()}`;
    }
  }

  return { externalId: null, title: null, type: 'text', source: 'text', messages };
}

function stripHtml(value: string): string {
  return value
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, ' ')
    .trim();
}
