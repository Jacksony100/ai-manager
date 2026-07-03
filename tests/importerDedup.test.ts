import { describe, expect, it } from 'vitest';
import { dedupeExamplePairs, exampleContentKey } from '../src/ingestion/importer';
import type { ExamplePair } from '../src/ingestion/pairing';

function pair(userMessage: string, ownerReply: string, id = ''): ExamplePair {
  return {
    userMessage,
    ownerReply,
    tags: [],
    userIntent: 'business_lead',
    dealStage: 'qualifying',
    qualityScore: 0.7,
    safetyScore: 1,
    action: 'keep',
    sourceChatId: id || null,
    findings: [],
  };
}

describe('importer dedup', () => {
  it('produces a stable key across case/whitespace variants', () => {
    expect(exampleContentKey('Нужен  САЙТ', 'Ок,  давай')).toBe(
      exampleContentKey('нужен сайт', 'ок, давай'),
    );
    expect(exampleContentKey('a', 'b')).not.toBe(exampleContentKey('a', 'c'));
  });

  it('keeps the first occurrence and drops content duplicates', () => {
    const pairs = [
      pair('Здравствуйте, чем поможете?', 'Смотри, расскажи задачу.', 'chat1'),
      pair('здравствуйте,  чем поможете?', 'СМОТРИ, расскажи задачу.', 'chat2'),
      pair('Сколько стоит?', 'Зависит от задачи.', 'chat3'),
    ];
    const unique = dedupeExamplePairs(pairs);
    expect(unique).toHaveLength(2);
    expect(unique[0].sourceChatId).toBe('chat1');
    expect(unique[1].userMessage).toBe('Сколько стоит?');
  });

  it('is a no-op when there are no duplicates', () => {
    const pairs = [pair('a', '1'), pair('b', '2')];
    expect(dedupeExamplePairs(pairs)).toHaveLength(2);
  });
});
