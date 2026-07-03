/**
 * Build data/imports/processed/sales_playbook.md from tag distribution, prices
 * and sample objection/price pairs, and refresh the 'playbook' style chunks.
 *
 * Usage: npm run build:sales-playbook
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { env, isOpenAIConfigured, llmModel } from '../src/config/env';
import { llmChat } from '../src/agent/llm';
import { prisma } from '../src/db/prisma';
import { PRODUCTS } from '../src/agent/offerEngine';
import { replaceStyleChunks, type StyleChunkInput } from '../src/style-memory/styleMemoryService';

async function synthesize(system: string, user: string): Promise<string | null> {
  if (!isOpenAIConfigured()) return null;
  try {
    const text = (
      await llmChat({
        model: llmModel(),
        temperature: 0.3,
        max_tokens: 1400,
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
  const examples = await prisma.conversationExample.findMany({
    where: { action: 'keep' },
    take: 2000,
  });

  const tagCounts: Record<string, number> = {};
  for (const example of examples) {
    for (const tag of example.tags) tagCounts[tag] = (tagCounts[tag] ?? 0) + 1;
  }
  const topTags = Object.entries(tagCounts).sort((a, b) => b[1] - a[1]);

  const objectionSamples = examples
    .filter((example) => example.tags.includes('objection_expensive'))
    .slice(0, 8)
    .map((example) => `- Клиент: ${example.userMessage}\n  менеджер: ${example.ownerReply}`)
    .join('\n');

  const priceLines = Object.values(PRODUCTS).map((product) => `- ${product.title} — ${product.amount} ₽`);

  const llmPlaybook = await synthesize(
    'Ты составляешь sales playbook для AI-ассистента по заявкам. Данные очищены от персональных данных. Сформируй markdown с разделами: Услуги, Типовые лиды, Типовые боли клиентов, Квалификация, Бриф, Цены MVP, Возражения, Когда нужен менеджер. По-русски, кратко, по делу. Не выдумывай конкретные цифры цен — используй переданные.',
    `Распределение тегов: ${topTags.map(([tag, count]) => `${tag}=${count}`).join(', ') || 'нет'}.\nЦены: ${priceLines.join('; ')}.\n\nПримеры работы с возражением «дорого»:\n${objectionSamples || 'нет'}`,
  );

  const playbook =
    llmPlaybook ??
    [
      '# Sales Playbook: студия менеджера',
      '',
      '## Услуги',
      '- сайты / лендинги',
      '- CRM',
      '- SaaS',
      '- Telegram/VK mini apps',
      '- AI-боты',
      '- AI-автоматизация',
      '- интеграции API',
      '- маркетинг и контент',
      '',
      '## Типовые лиды',
      ...(topTags.length ? topTags.map(([tag, count]) => `- ${tag}: ${count}`) : ['- (нет данных)']),
      '',
      '## Типовые боли клиентов',
      '- мало заявок, ручная рутина, хаос в учёте, слабая упаковка.',
      '',
      '## Квалификация',
      '- ниша, задача, что уже есть, сроки, бюджет, кто принимает решение.',
      '',
      '## Бриф',
      '- собрать вводные короткими вопросами, по одному за раз.',
      '',
      '## Цены MVP',
      ...priceLines,
      '',
      '## Возражения',
      objectionSamples || '- «дорого» → объяснить ценность первого платного шага, не давать скидку.',
      '',
      '## Когда нужен менеджер',
      '- точная/финальная цена, скидки, договор, конфликт, нестандартный проект.',
    ].join('\n');

  const outDir = path.resolve('data/imports/processed');
  mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, 'sales_playbook.md');
  writeFileSync(outPath, playbook, 'utf8');

  // Split into retrievable per-section chunks (by markdown H2).
  const sections = playbook
    .split(/\n(?=## )/)
    .map((section) => section.trim())
    .filter(Boolean);
  const chunks: StyleChunkInput[] = sections.map((section, index) => {
    const title = section.match(/^##\s+(.+)$/m)?.[1] ?? `section_${index}`;
    return { type: 'playbook', title, content: section, score: sections.length - index };
  });

  const stored = await replaceStyleChunks('sales_playbook', 'playbook', chunks);
  console.log(`sales_playbook.md записан: ${outPath}`);
  console.log(`Источник: ${llmPlaybook ? 'LLM' : 'детерминированный шаблон'}`);
  console.log(`Playbook chunks обновлены: ${stored}`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
