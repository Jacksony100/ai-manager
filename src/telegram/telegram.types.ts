export interface TelegramUser {
  id: number;
  is_bot?: boolean;
  first_name?: string;
  last_name?: string;
  username?: string;
}

export interface TelegramChat {
  id: number;
  type: 'private' | 'group' | 'supergroup' | 'channel' | string;
  username?: string;
  first_name?: string;
  last_name?: string;
  title?: string;
}

export interface TelegramPhotoSize {
  file_id: string;
  file_unique_id?: string;
  width?: number;
  height?: number;
  file_size?: number;
}

export interface TelegramDocument {
  file_id: string;
  file_unique_id?: string;
  file_name?: string;
  mime_type?: string;
  file_size?: number;
}

export interface TelegramMessage {
  message_id: number;
  date?: number;
  chat: TelegramChat;
  from?: TelegramUser;
  text?: string;
  caption?: string;
  business_connection_id?: string;
  photo?: TelegramPhotoSize[];
  document?: TelegramDocument;
}

export interface TelegramBusinessRights {
  can_reply?: boolean;
  can_read_messages?: boolean;
  can_delete_sent_messages?: boolean;
  can_delete_all_messages?: boolean;
  can_edit_name?: boolean;
  can_edit_bio?: boolean;
  can_edit_profile_photo?: boolean;
  can_edit_username?: boolean;
  can_change_gift_settings?: boolean;
  can_view_gifts_and_stars?: boolean;
  can_convert_gifts_to_stars?: boolean;
  can_transfer_and_upgrade_gifts?: boolean;
  can_transfer_stars?: boolean;
  can_manage_stories?: boolean;
}

export interface TelegramBusinessConnection {
  id: string;
  user?: TelegramUser;
  user_chat_id?: number;
  date?: number;
  rights?: TelegramBusinessRights;
  can_reply?: boolean;
  is_enabled?: boolean;
}

export interface TelegramDeletedBusinessMessages {
  business_connection_id: string;
  chat: TelegramChat;
  message_ids: number[];
}

export interface TelegramUpdate {
  update_id?: number;
  business_connection?: TelegramBusinessConnection;
  business_message?: TelegramMessage;
  edited_business_message?: TelegramMessage;
  deleted_business_messages?: TelegramDeletedBusinessMessages;
  message?: TelegramMessage;
}

export function messageText(message: TelegramMessage): string {
  return (message.text ?? message.caption ?? '').trim();
}

export interface ReceiptAttachment {
  fileId: string;
  mime: string;
  kind: 'photo' | 'document';
}

/**
 * A receipt-like attachment (image or PDF) on a message, or null. Used to
 * auto-ingest transfer/SBP receipts a client sends in the chat (spec §6).
 */
export function messageReceiptAttachment(message: TelegramMessage): ReceiptAttachment | null {
  if (message.photo && message.photo.length > 0) {
    // The last photo size is the largest/highest-resolution.
    const largest = message.photo[message.photo.length - 1];
    return { fileId: largest.file_id, mime: 'image/jpeg', kind: 'photo' };
  }
  const doc = message.document;
  if (doc && /^image\/|^application\/pdf$/i.test(doc.mime_type ?? '')) {
    return { fileId: doc.file_id, mime: doc.mime_type ?? 'application/octet-stream', kind: 'document' };
  }
  return null;
}

export interface DocumentAttachment {
  fileId: string;
  fileName: string;
  mime: string;
  fileSize?: number;
}

/**
 * Any document attachment on a message (used to detect a filled brief the client
 * sent back — spec §1.4). Unlike `messageReceiptAttachment`, this returns ALL
 * document types (docx, pdf, txt…) so the brief intake can decide.
 */
export function messageDocumentAttachment(message: TelegramMessage): DocumentAttachment | null {
  const doc = message.document;
  if (!doc) return null;
  return {
    fileId: doc.file_id,
    fileName: doc.file_name ?? 'file',
    mime: doc.mime_type ?? 'application/octet-stream',
    fileSize: doc.file_size,
  };
}
