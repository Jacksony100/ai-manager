import { describe, expect, it } from 'vitest';
import { messageReceiptAttachment } from '../src/telegram/telegram.types';

const base = { message_id: 1, chat: { id: 5, type: 'private' as const } };

describe('messageReceiptAttachment (spec §6)', () => {
  it('picks the largest photo size', () => {
    const a = messageReceiptAttachment({
      ...base,
      photo: [
        { file_id: 'small', width: 90, height: 90 },
        { file_id: 'big', width: 1280, height: 1280 },
      ],
    });
    expect(a).toEqual({ fileId: 'big', mime: 'image/jpeg', kind: 'photo' });
  });

  it('accepts image/pdf documents', () => {
    expect(messageReceiptAttachment({ ...base, document: { file_id: 'd', mime_type: 'application/pdf' } })?.kind).toBe('document');
    expect(messageReceiptAttachment({ ...base, document: { file_id: 'd', mime_type: 'image/png' } })?.mime).toBe('image/png');
  });

  it('ignores non-receipt attachments and plain text', () => {
    expect(messageReceiptAttachment({ ...base, document: { file_id: 'd', mime_type: 'application/zip' } })).toBeNull();
    expect(messageReceiptAttachment({ ...base, text: 'привет' })).toBeNull();
  });
});
