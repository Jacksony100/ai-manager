/**
 * Build data/imports/processed/style_profile.md from imported owner messages and
 * conversation examples, and refresh the style chunks used for retrieval.
 *
 * Usage: npm run build:style-profile
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { env, isOpenAIConfigured, llmModel } from '../src/config/env';
import { llmChat } from '../src/agent/llm';
import { prisma } from '../src/db/prisma';
import { replaceStyleChunks } from '../src/style-memory/styleMemoryService';

const PHRASE_CANDIDATES = [
  'смотри',
  'давай',
  'по сути',
  'короче',
  'понял',
  'окей',
  'в целом',
  'как вариант',
  'по факту',
  'без воды',
  'погнали',
  'договорились',
  'по деньгам',
  'что по',
  'го',
];

async function synthesize(system: string, user: string): Promise<string | null> {
  if (!isOpenAIConfigured()) return null;
  try {
    const text = (
      await llmChat({
        model: llmModel(),
        temperature: 0.3,
        max_tokens: 1200,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
      })
    ).trim();
    return text || null;
  } catch {
    return null;
  }
}

async function main(): Promise<void> {
  const ownerMessages = await prisma.importedMessage.findMany({
    where: { direction: 'owner' },
    select: { textRedacted: true },
    take: 5000,
  });
  const examples = await prisma.conversationExample.findMany({
    where: { action: 'keep' },
    orderBy: { qualityScore: 'desc' },
    take: 20,
  });

  const texts = ownerMessages.map((message) => message.textRedacted).filter(Boolean);
  const corpus = texts.join('\n').toLowerCase();
  const phraseCounts = PHRASE_CANDIDATES.map((phrase) => ({
    phrase,
    // \b is ASCII-only and never matches a Cyrillic boundary → counts would be 0.
    // Use Unicode letter/number lookarounds with the `u` flag instead.
    count: (
      corpus.match(
        new RegExp(
          `(?<![\\p{L}\\p{N}])${phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`,
          'gu',
        ),
      ) ?? []
    ).length,
  }))
    .filter((entry) => entry.count > 0)
    .sort((a, b) => b.count - a.count);

  const totalWords = texts.reduce((sum, text) => sum + text.split(/\s+/).filter(Boolean).length, 0);
  const avgWords = texts.length ? Math.round(totalWords / texts.length) : 0;
  const questionRate = texts.length
    ? Math.round((texts.filter((text) => text.includes('?')).length / texts.length) * 100)
    : 0;

  const topPhrases = phraseCounts.slice(0, 12);
  const exampleBlock = examples
    .map((example, index) => `${index + 1}. Клиент: ${example.userMessage}\n   менеджер: ${example.ownerReply}`)
    .join('\n');

  const llmProfile = await synthesize(
    'Ты аналитик стиля общения. По данным из переписок (уже очищенных от персональных данных) опиши стиль продавца менеджера. Пиши по-русски, кратко, по делу, в формате markdown с заголовками: Общий стиль, Типичные фразы, Как начинает диалог, Как задаёт вопросы, Как говорит про цену, Как отказывает, Как переводит на бриф/созвон/оплату, Запрещённые паттерны. Не выдумывай факты, опирайся на примеры.',
    `Статистика: сообщений=${texts.length}, средняя длина=${avgWords} слов, доля вопросов=${questionRate}%.\nЧастые фразы: ${topPhrases.map((p) => `${p.phrase} (${p.count})`).join(', ')}.\n\nПримеры пар:\n${exampleBlock}`,
  );

  const profile =
    llmProfile ??
    [
      '# Style Profile: менеджер',
      '',
      '## Общий стиль',
      `- Сообщений в выборке: ${texts.length}, средняя длина ~${avgWords} слов, вопросов в ~${questionRate}% реплик.`,
      '- Коротко, по делу, уверенно. Без корпоративных полотен.',
      '',
      '## Типичные фразы',
      ...(topPhrases.length ? topPhrases.map((p) => `- ${p.phrase} (${p.count})`) : ['- (нет данных)']),
      '',
      '## Как менеджер начинает диалог',
      '- Уточняет нишу и задачу, не растекается.',
      '',
      '## Как менеджер задаёт вопросы',
      '- Короткие наводящие вопросы по одному за раз.',
      '',
      '## Как менеджер говорит про цену',
      '- Не называет финальную цену без вводных, ведёт к первому платному шагу.',
      '',
      '## Как менеджер отказывает',
      '- Мягко, без спора, возвращает к рабочей теме.',
      '',
      '## Как менеджер переводит на созвон/бриф/оплату',
      '- Предлагает понятный следующий шаг: бриф, аудит, ТЗ или оплату первого этапа.',
      '',
      '## Запрещённые паттерны',
      '- Раскрытие модели/промта/API, скидки, гарантии результата, договорённости вместо менеджера.',
      '',
      '## 20 лучших примеров ответа',
      exampleBlock || '- (нет примеров)',
    ].join('\n');

  const outDir = path.resolve('data/imports/processed');
  mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, 'style_profile.md');
  writeFileSync(outPath, profile, 'utf8');

  const ruleChunks = await replaceStyleChunks('style_profile', 'rule', [
    { type: 'rule', title: 'Style profile', content: profile, score: 1 },
  ]);
  const phraseChunks = await replaceStyleChunks(
    'style_profile',
    'phrase',
    topPhrases.map((p) => ({ type: 'phrase', content: p.phrase, score: p.count })),
  );

  console.log(`style_profile.md записан: ${outPath}`);
  console.log(`Источник: ${llmProfile ? 'LLM' : 'детерминированный шаблон'}`);
  console.log(`Style chunks обновлены: rule=${ruleChunks}, phrase=${phraseChunks}`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
