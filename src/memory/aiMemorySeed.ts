import '../config/env';
import { prisma as defaultPrisma } from '../db/prisma';
import {
  assertNamespace,
  chunkMarkdown,
  planChunkSync,
  sha256,
  type MemoryNamespace,
} from './memoryService';
import { invalidateKnowledgeBaseCache } from './knowledgeBase';

export const DEMO_MEMORY_SEED_SOURCE = 'manual_seed';
export const DEMO_MEMORY_SEED_PATH = 'demo_portfolio_sales_playbook';
export const DEMO_STYLE_SOURCE = 'manual_seed:demo_portfolio_sales_playbook';

// Defensive filter: strips residual "grey"/illegal wording from an uploaded
// export before it can enter the knowledge base or a live reply.
const UNSAFE_CONTEXT_PATTERN =
  /чит[а-яёa-z-]*|cheat[a-z-]*|накрут[а-яёa-z-]*|сер[а-яё-]*\s+схем[а-яё-]*|сер[а-яё-]*\s+оффер[а-яё-]*|нелегал[а-яёa-z-]*/gi;
const UNSAFE_CONTEXT_REPLACEMENT = 'устаревший неиспользуемый контекст';

export const DEMO_ACTIVE_KB = [
  'Мы — digital-студия. Собираем для бизнеса сайты, лендинги, CRM, кабинеты, AI-сервисы, AI-менеджеров, Telegram/VK mini apps, автоматизации и интеграции.',
  'Тон: деловой, спокойный, уверенный, на "вы", без фамильярности. Не обещать невозможное, не выдумывать цены, сроки, результаты и метрики. Вести клиента к следующему шагу: ниша -> задача -> текущая ситуация -> цель -> смета -> аудит/созвон/оплата.',
  'Главный входной оффер - бесплатный аудит: посмотреть текущую ситуацию, задать несколько вопросов и предложить понятный план, что делать сначала, сколько это может стоить и где можно сэкономить. Предлагать аудит, когда задача размытая, нет бюджета, клиент сомневается, нужно сравнить варианты или аккуратно довести до сметы.',
  'Услуги: сайты и лендинги; интернет-магазины и каталоги; CRM, админки и личные кабинеты; AI-сервисы и AI-автоматизация; Telegram/VK mini apps; интеграции с ЮKassa, СБП, Telegram Business, CRM/API, webhooks; поддержка и доработки.',
  'Портфолио: https://example.com/. Если клиент просит портфолио, кейсы, примеры работ или похожие проекты, дать ссылку и, если включено настройками, кратко подобрать релевантные кейсы.',
  'Демо-кейсы (замените на свои). Для AI/SaaS/CRM: Nova Marketing AI, ChiefBot. Для сайтов/лендингов: NutriPath, Mindful, Studio Interior. Для e-commerce/каталогов: Stroom Store, Atlas CRM без NDA-деталей. Для CRM/кабинетов: HomeHub, Atlas CRM, Bistro OS, Nova Marketing AI. Для mini app/Telegram: ChiefBot, Bistro OS, Orbit. Для ресторанов: Bistro OS. Для недвижимости: HomeHub. Для экспертов: NutriPath, Mindful, Studio Interior.',
  'После портфолио мягко возвращать к продаже: уточнить нишу, что нужно запустить, что уже есть, нужна ли заявка/автоматизация/кабинет, и предложить бесплатный аудит с последующей сметой. Если режим не link_only, не заканчивать просто ссылкой.',
  'Срочно звать менеджера: клиент просит человека/менеджера лично; жалоба, претензия, возврат, суд; оплатил, но оплата не подтверждена; чек не совпал; договор, NDA, закрывающие документы; вопрос влияет на деньги/обязательства и AI не уверен. Urgent: готов оплатить, просит счет/ссылку/реквизиты, срочно/горит/сегодня/до вечера/запуск завтра, высокий бюджет, несколько сообщений подряд без ответа. Warning: скидка, гарантия, нестандартная интеграция, сомнения, VIP/партнерство.',
  'Нельзя: выдавать AI за менеджера или человека, если режим требует честного disclosure; придумывать кейсы; обещать точные сроки/цены без вводных; раскрывать NDA-детали; использовать старый серый или нелегальный контекст; спамить срочными уведомлениями.',
].join('\n\n');

export interface MemorySeedDocument {
  namespace: MemoryNamespace;
  title: string;
  content: string;
  tags: string[];
}

export interface MemorySeedStyleChunk {
  type: 'playbook' | 'service' | 'rule' | 'objection';
  title: string;
  content: string;
  tags: string[];
  score: number;
}

export interface DemoMemorySeedPlan {
  documents: MemorySeedDocument[];
  styleChunks: MemorySeedStyleChunk[];
}

export interface DemoMemorySeedResult {
  documents: number;
  chunksWritten: number;
  chunksDeleted: number;
  styleChunksInserted: number;
  styleChunksDeleted: number;
  disabledOldKb: number;
}

function normalizeMarkdown(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

export function sanitizeDemoMemorySeed(markdown: string): string {
  return normalizeMarkdown(markdown).replace(UNSAFE_CONTEXT_PATTERN, UNSAFE_CONTEXT_REPLACEMENT);
}

interface NumberedSection {
  id: number;
  heading: string;
  text: string;
}

function splitNumberedSections(markdown: string): NumberedSection[] {
  const sections: NumberedSection[] = [];
  const matches = [...markdown.matchAll(/^##\s+(\d+)\.\s+.+$/gm)];
  for (let i = 0; i < matches.length; i += 1) {
    const match = matches[i];
    const next = matches[i + 1];
    const start = match.index ?? 0;
    const end = next?.index ?? markdown.length;
    sections.push({
      id: Number(match[1]),
      heading: match[0].replace(/^##\s+\d+\.\s+/, '').trim(),
      text: markdown.slice(start, end).trim(),
    });
  }
  return sections;
}

function joinSections(sections: NumberedSection[], ids: number[]): string {
  const byId = new Map(sections.map((section) => [section.id, section.text]));
  return ids
    .map((id) => byId.get(id))
    .filter((section): section is string => Boolean(section))
    .join('\n\n')
    .trim();
}

function doc(namespace: MemoryNamespace, title: string, content: string, tags: string[]): MemorySeedDocument {
  return { namespace: assertNamespace(namespace), title, content: normalizeMarkdown(content), tags };
}

function style(
  type: MemorySeedStyleChunk['type'],
  title: string,
  content: string,
  tags: string[],
  score: number,
): MemorySeedStyleChunk {
  return { type, title, content: normalizeMarkdown(content), tags, score };
}

export function buildDemoMemorySeedPlan(markdown: string): DemoMemorySeedPlan {
  const sanitized = sanitizeDemoMemorySeed(markdown);
  const sections = splitNumberedSections(sanitized);
  const isCustomerDemoScope =
    /Демонстрационный scope|Что будет в панели управления|Acceptance criteria для заказчика/i.test(
      sanitized,
    );

  const services = isCustomerDemoScope ? joinSections(sections, [2, 6, 7, 8]) : joinSections(sections, [3]);
  const portfolio = isCustomerDemoScope ? joinSections(sections, [3, 4, 6]) : joinSections(sections, [4, 5, 6, 7]);
  const policy = isCustomerDemoScope ? joinSections(sections, [1, 2, 5, 7, 8, 9]) : joinSections(sections, [1, 2, 8, 9, 10]);
  const objections = isCustomerDemoScope ? joinSections(sections, [3, 5, 6, 8]) : joinSections(sections, [7, 8, 9]);
  const urgent = isCustomerDemoScope ? joinSections(sections, [5, 6, 8]) : joinSections(sections, [9, 10]);

  const documents = [
    doc('kb', 'Demo active sales knowledge base', DEMO_ACTIVE_KB, [
      'demo',
      'sales',
      'portfolio',
    ]),
    doc('case', 'Demo portfolio cases and matching rules', portfolio || sanitized, [
      'portfolio',
      'cases',
      'demo',
    ]),
    doc('policy', 'Demo sales, identity and urgent policy', policy || DEMO_ACTIVE_KB, [
      'policy',
      'urgent',
      'identity',
    ]),
    doc('objection', 'Demo portfolio replies, objections and handoff rules', objections || policy, [
      'objection',
      'handoff',
      'portfolio',
    ]),
  ].filter((item) => item.content.trim().length > 0);

  const styleChunks = [
    style('playbook', 'Demo: core offer and tone', DEMO_ACTIVE_KB, [
      'demo',
      'sales',
      'audit',
    ], 100),
    style('service', 'Demo services', services || DEMO_ACTIVE_KB, [
      'service',
      'catalog',
      'sales',
    ], 80),
    style('service', 'Demo portfolio cases', portfolio || DEMO_ACTIVE_KB, [
      'portfolio',
      'case',
      'crm',
      'ai',
      'miniapp',
    ], 78),
    style('objection', 'Portfolio answers and return to sale', objections || DEMO_ACTIVE_KB, [
      'portfolio',
      'objection',
      'cta',
    ], 70),
    style('rule', 'Urgent handoff and forbidden context', urgent || DEMO_ACTIVE_KB, [
      'urgent',
      'handoff',
      'policy',
    ], 72),
  ];

  return { documents, styleChunks };
}

async function upsertSeedDocument(prisma: any, item: MemorySeedDocument): Promise<{ written: number; deleted: number }> {
  const sourcePath = `${DEMO_MEMORY_SEED_PATH}/${item.namespace}`;
  const now = new Date().toISOString();
  const document = await prisma.memoryDocument.upsert({
    where: {
      source_sourcePath_namespace: {
        source: DEMO_MEMORY_SEED_SOURCE,
        sourcePath,
        namespace: item.namespace,
      },
    },
    create: {
      source: DEMO_MEMORY_SEED_SOURCE,
      sourcePath,
      namespace: item.namespace,
      title: item.title,
      contentHash: sha256(item.content),
      tags: item.tags,
      metadata: {
        seed: DEMO_MEMORY_SEED_PATH,
        importedAt: now,
        disabled: false,
      },
    },
    update: {
      title: item.title,
      contentHash: sha256(item.content),
      tags: item.tags,
      metadata: {
        seed: DEMO_MEMORY_SEED_PATH,
        importedAt: now,
        disabled: false,
      },
    },
  });

  const nextTexts = chunkMarkdown(item.content, { maxChars: 1500 });
  const existing = await prisma.memoryChunk.findMany({
    where: { documentId: document.id },
    select: { chunkIndex: true, textHash: true },
    orderBy: { chunkIndex: 'asc' },
  });
  const plan = planChunkSync(existing, nextTexts);

  for (const chunk of plan.toWrite) {
    await prisma.memoryChunk.upsert({
      where: { documentId_chunkIndex: { documentId: document.id, chunkIndex: chunk.chunkIndex } },
      create: {
        documentId: document.id,
        namespace: item.namespace,
        chunkIndex: chunk.chunkIndex,
        text: chunk.text,
        textHash: chunk.textHash,
        embedding: [],
        tags: item.tags,
        metadata: { seed: DEMO_MEMORY_SEED_PATH },
      },
      update: {
        text: chunk.text,
        textHash: chunk.textHash,
        tags: item.tags,
        metadata: { seed: DEMO_MEMORY_SEED_PATH },
      },
    });
  }

  if (plan.deleteIndexes.length > 0) {
    await prisma.memoryChunk.deleteMany({
      where: { documentId: document.id, chunkIndex: { in: plan.deleteIndexes } },
    });
  }

  return { written: plan.toWrite.length, deleted: plan.deleteIndexes.length };
}

async function disableOldTelegramKb(prisma: any): Promise<number> {
  const rows = await prisma.memoryDocument.findMany({
    where: { namespace: 'kb', source: 'telegram_export', sourcePath: 'active' },
    select: { id: true, metadata: true },
  });
  for (const row of rows) {
    await prisma.memoryDocument.update({
      where: { id: row.id },
      data: {
        metadata: {
          ...((row.metadata as Record<string, unknown> | null) ?? {}),
          disabled: true,
          disabledBy: DEMO_MEMORY_SEED_PATH,
          disabledAt: new Date().toISOString(),
        },
      },
    });
  }
  return rows.length;
}

export async function seedDemoMemory(
  markdown: string,
  options: { prisma?: any; disableOldTelegramKb?: boolean } = {},
): Promise<DemoMemorySeedResult> {
  const prisma = options.prisma ?? defaultPrisma;
  const plan = buildDemoMemorySeedPlan(markdown);
  let chunksWritten = 0;
  let chunksDeleted = 0;

  for (const item of plan.documents) {
    const result = await upsertSeedDocument(prisma, item);
    chunksWritten += result.written;
    chunksDeleted += result.deleted;
  }

  let disabledOldKb = 0;
  if (options.disableOldTelegramKb !== false) {
    disabledOldKb = await disableOldTelegramKb(prisma);
  }

  const deleted = await prisma.styleChunk.deleteMany({
    where: { source: { startsWith: DEMO_STYLE_SOURCE } },
  });
  if (plan.styleChunks.length > 0) {
    await prisma.styleChunk.createMany({
      data: plan.styleChunks.map((chunk, index) => ({
        type: chunk.type,
        title: chunk.title,
        content: chunk.content,
        tags: chunk.tags,
        source: `${DEMO_STYLE_SOURCE}:${index + 1}`,
        score: chunk.score,
        embedding: [],
      })),
    });
  }

  invalidateKnowledgeBaseCache();

  return {
    documents: plan.documents.length,
    chunksWritten,
    chunksDeleted,
    styleChunksInserted: plan.styleChunks.length,
    styleChunksDeleted: deleted.count,
    disabledOldKb,
  };
}
