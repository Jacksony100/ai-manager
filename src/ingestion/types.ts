export type MessageDirection = 'owner' | 'contact' | 'system';

export interface ParsedMessage {
  externalId: string | null;
  direction: MessageDirection;
  senderName: string | null;
  senderId: string | null;
  text: string;
  date: Date | null;
  raw?: unknown;
}

export interface ParsedChat {
  externalId: string | null;
  title: string | null;
  type: string | null;
  source: string; // telegram_json | telegram_html | text
  messages: ParsedMessage[];
}

export interface ParsedTelegramExport {
  source: string;
  ownerNameHint: string | null;
  chats: ParsedChat[];
}
