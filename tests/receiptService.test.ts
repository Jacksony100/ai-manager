import { describe, expect, it } from 'vitest';
import {
  analyzeReceipt,
  decideReceiptStatus,
  evaluateReceipt,
  parseReceiptAnalysis,
} from '../src/payments/receiptService';

describe('parseReceiptAnalysis', () => {
  it('extracts amount/recipient/date/confidence from a JSON reply', () => {
    const raw = JSON.stringify({
      amount: 20000,
      currency: 'RUB',
      date: '2026-07-01T10:00:00Z',
      recipient: 'менеджер студии',
      bank: 'Т-Банк',
      operationStatus: 'успешно',
      transactionRef: 'A123456',
      confidence: 0.92,
    });
    const a = parseReceiptAnalysis(raw);
    expect(a.amountDetected).toBe(20000);
    expect(a.recipientDetected).toBe('менеджер студии');
    expect(a.transactionRef).toBe('A123456');
    expect(a.confidence).toBeCloseTo(0.92);
  });

  it('handles amounts with spaces/currency and clamps confidence', () => {
    const a = parseReceiptAnalysis('{"amount":"20 000,00 ₽","confidence":5}');
    expect(a.amountDetected).toBe(20000);
    expect(a.confidence).toBe(1);
  });

  it('returns an empty analysis for junk', () => {
    const a = parseReceiptAnalysis('no json here');
    expect(a.amountDetected).toBeNull();
    expect(a.confidence).toBe(0);
  });
});

describe('evaluateReceipt', () => {
  it('matches amount within tolerance and recipient by token', () => {
    const analysis = parseReceiptAnalysis('{"amount":20000,"recipient":" менеджер Сергеевич","confidence":0.9}');
    const match = evaluateReceipt(analysis, { expectedAmount: 20000, expectedRecipient: 'менеджер студии' });
    expect(match.matchesAmount).toBe(true);
    expect(match.matchesRecipient).toBe(true);
  });

  it('flags an amount mismatch', () => {
    const analysis = parseReceiptAnalysis('{"amount":5000,"recipient":"Кто-то","confidence":0.9}');
    const match = evaluateReceipt(analysis, { expectedAmount: 20000, expectedRecipient: 'менеджер студии' });
    expect(match.matchesAmount).toBe(false);
  });
});

describe('decideReceiptStatus', () => {
  const analysis = parseReceiptAnalysis('{"amount":20000,"recipient":"менеджер","confidence":0.95}');

  it('always needs review when no auto-approve threshold is set (spec §6)', () => {
    const status = decideReceiptStatus(analysis, { matchesAmount: true, matchesRecipient: true }, { autoApproveReceiptMinConfidence: null });
    expect(status).toBe('needs_review');
  });

  it('auto-approves above threshold with no contradicting mismatch', () => {
    const status = decideReceiptStatus(analysis, { matchesAmount: true, matchesRecipient: true }, { autoApproveReceiptMinConfidence: 0.9 });
    expect(status).toBe('approved');
  });

  it('keeps needs_review when the amount does not match (spec §6)', () => {
    const status = decideReceiptStatus(analysis, { matchesAmount: false, matchesRecipient: true }, { autoApproveReceiptMinConfidence: 0.9 });
    expect(status).toBe('needs_review');
  });

  it('never auto-approves an unverifiable receipt (amount + recipient both unknown)', () => {
    // High confidence alone must not pass a payment where nothing was verified.
    const status = decideReceiptStatus(analysis, { matchesAmount: null, matchesRecipient: null }, { autoApproveReceiptMinConfidence: 0.8 });
    expect(status).toBe('needs_review');
  });

  it('auto-approves when at least one field positively matches', () => {
    const status = decideReceiptStatus(analysis, { matchesAmount: true, matchesRecipient: null }, { autoApproveReceiptMinConfidence: 0.8 });
    expect(status).toBe('approved');
  });
});

describe('analyzeReceipt', () => {
  it('spec §15.9: extracts fields from a stubbed OCR/LLM response', async () => {
    const a = await analyzeReceipt(
      { ocrText: 'Перевод 20000 руб менеджеру', expectedAmount: 20000 },
      { chat: async () => '{"amount":20000,"recipient":"менеджер","confidence":0.8}' },
    );
    expect(a.amountDetected).toBe(20000);
    expect(a.confidence).toBeCloseTo(0.8);
  });

  it('returns an empty analysis (→ needs_review) with no text/image', async () => {
    const a = await analyzeReceipt({}, { chat: async () => '{"amount":1}' });
    expect(a.amountDetected).toBeNull();
    expect(a.confidence).toBe(0);
  });
});
