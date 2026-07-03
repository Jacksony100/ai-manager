import type { Prisma, PortfolioCase } from '@prisma/client';
import { prisma } from '../db/prisma';
import { logger } from '../utils/logger';
import { DEFAULT_PORTFOLIO_URL, type PortfolioSettings } from '../settings/settingsService';

/**
 * Portfolio / cases engine (spec §2–§6). The AI answers "покажите портфолио /
 * есть кейсы / примеры сайтов" by linking example.com and, when enabled,
 * telling 2–4 relevant cases picked from an admin-editable cache. The site is
 * NEVER live-fetched on a client message — cases are seeded / synced ahead of
 * time. NDA/private cases are mentionable only without commercial details.
 *
 * Matching + rendering are pure functions (no DB) so they're unit-testable; the
 * thin DB wrappers load active cases and delegate to them.
 */

// Statuses that must never be described as a public, shippable reference.
const PRIVATE_STATUSES = new Set(['private', 'nda']);

/** The shape the matcher/renderer need — works for both seed data and DB rows. */
export type PortfolioCaseLike = Pick<
  PortfolioCase,
  | 'slug'
  | 'title'
  | 'subtitle'
  | 'description'
  | 'status'
  | 'categories'
  | 'tags'
  | 'targetNiches'
  | 'services'
  | 'techStack'
  | 'businessValue'
  | 'safeToMention'
  | 'isFeatured'
> & { isActive?: boolean };

export interface FindCasesInput {
  text: string;
  niche?: string | null;
  serviceTags?: string[];
  limit?: number;
  includePrivate?: boolean;
}

// ---------------------------------------------------------------------------
// Keyword → service-tag derivation (spec §6). The returned tags share the same
// controlled vocabulary the seed cases use in their `services`/`categories`.
// ---------------------------------------------------------------------------
const TAG_PATTERNS: Array<{ tag: string; re: RegExp }> = [
  { tag: 'landing', re: /лендинг|одностраничник|landing|посадочн/i },
  { tag: 'web', re: /сайт|веб|web|страниц/i },
  { tag: 'ecommerce', re: /магазин|интернет-?магазин|товар|продаж товаров|ecommerce|e-commerce|витрин|корзин/i },
  { tag: 'catalog', re: /каталог|catalog|карточк товар/i },
  { tag: 'crm', re: /crm|срм|админк|кабинет|заявк|dashboard|учет|учёт|клиентск баз/i },
  { tag: 'saas', re: /saas|сервис|платформ/i },
  { tag: 'ai', re: /\bai\b|нейросет|искусственн|gpt|\bчат-?бот\b|\bбот\b|ассистент/i },
  { tag: 'automation', re: /автоматизац|автоматиз|интеграц|api/i },
  { tag: 'miniapp', re: /mini ?app|мини-?апп|miniapp|мини приложен/i },
  { tag: 'telegram', re: /телеграм|telegram|\bвк\b|\bvk\b/i },
  { tag: 'agent', re: /агент|agent/i },
  { tag: 'marketing', re: /маркетинг|контент|smm|продвижен|реклам/i },
  { tag: 'security', re: /безопасност|пентест|security|аудит безопасн/i },
  { tag: 'design', re: /дизайн|интерьер|design|брендинг|упаковк/i },
  { tag: 'seo', re: /\bseo\b|сео|поисков продвижен/i },
  { tag: 'realestate', re: /недвижимост|риелтор|квартир|строительств|ремонт/i },
  { tag: 'restaurant', re: /ресторан|кафе|доставк еды|меню|бронирован стол|кейтеринг/i },
  { tag: 'expert', re: /психолог|нутрициолог|коуч|эксперт|специалист|консультац|практик/i },
];

/** Derive service tags from a client's free-text message (spec §6). */
export function deriveServiceTags(text: string): string[] {
  const out = new Set<string>();
  for (const { tag, re } of TAG_PATTERNS) {
    if (re.test(text)) out.add(tag);
  }
  return [...out];
}

/** Lowercased searchable token set for a case (categories ∪ tags ∪ services ∪ niches). */
function caseTokens(c: PortfolioCaseLike): Set<string> {
  const tokens = new Set<string>();
  for (const arr of [c.categories, c.tags, c.services, c.targetNiches]) {
    for (const t of arr ?? []) tokens.add(String(t).toLowerCase().trim());
  }
  return tokens;
}

function tokensMatch(tokens: Set<string>, tag: string): boolean {
  if (tokens.has(tag)) return true;
  // Loose containment so "e-commerce"/"real estate" match "ecommerce"/"realestate".
  for (const t of tokens) {
    const norm = t.replace(/[^a-zа-яё0-9]/gi, '');
    if (norm === tag || t.includes(tag) || tag.includes(t)) return true;
  }
  return false;
}

/**
 * Pure relevance selection (spec §6): score by service-tag / niche overlap,
 * fall back to featured, drop unsafe and (unless allowed) private/NDA cases,
 * then take the top `limit`. Stable, deterministic ordering.
 */
export function selectRelevantCases(
  cases: PortfolioCaseLike[],
  input: FindCasesInput,
): PortfolioCaseLike[] {
  const limit = Math.min(Math.max(input.limit ?? 3, 1), 5);
  const includePrivate = input.includePrivate ?? false;
  const derived = new Set([...deriveServiceTags(input.text), ...(input.serviceTags ?? [])]);
  const niche = (input.niche ?? '').toLowerCase().trim();

  const eligible = cases.filter((c) => {
    if (c.isActive === false) return false;
    if (c.safeToMention === false) return false;
    if (!includePrivate && PRIVATE_STATUSES.has(c.status)) return false;
    return true;
  });

  const scored = eligible.map((c, index) => {
    const tokens = caseTokens(c);
    let score = 0;
    for (const tag of derived) if (tokensMatch(tokens, tag)) score += 3;
    if (niche) {
      for (const t of tokens) {
        if (t && (t.includes(niche) || niche.includes(t))) {
          score += 4;
          break;
        }
      }
    }
    if (c.isFeatured) score += 1;
    return { c, score, index };
  });

  const anyMatch = scored.some((s) => s.score > (s.c.isFeatured ? 1 : 0));
  const pool = anyMatch ? scored.filter((s) => s.score > 0) : scored;

  pool.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.c.isFeatured !== b.c.isFeatured) return a.c.isFeatured ? -1 : 1;
    return a.index - b.index;
  });

  return pool.slice(0, limit).map((s) => s.c);
}

// ---------------------------------------------------------------------------
// Rendering (spec §8, §16). Plain text only — no markdown / lists with '*'.
// ---------------------------------------------------------------------------
function shorten(text: string, max = 160): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max).trimEnd()}…` : clean;
}

/** One numbered "N. Title — description" line per case (spec §8). */
export function formatCaseLines(
  cases: PortfolioCaseLike[],
  opts: { includeTechStack?: boolean } = {},
): string {
  return cases
    .map((c, i) => {
      const desc = shorten(c.subtitle?.trim() || c.description);
      const parts = [`${i + 1}. ${c.title} — ${desc}`];
      if (PRIVATE_STATUSES.has(c.status)) parts.push('детали частично под NDA');
      if (opts.includeTechStack && c.techStack?.length) {
        parts.push(`стек: ${c.techStack.slice(0, 6).join(', ')}`);
      }
      return parts.join(' · ');
    })
    .join('\n');
}

export interface BuildReplyInput {
  settings: PortfolioSettings;
  cases: PortfolioCaseLike[];
  /** Whether the client's niche/task is still unknown (drives ask-niche behavior). */
  nicheKnown?: boolean;
}

const CTA_LINE =
  'Чтобы подобрать самый близкий пример, подскажите, пожалуйста, какая у вас ниша и что хотите собрать: сайт, CRM, AI-бот или автоматизацию?';

/**
 * Compose the full client-facing portfolio answer from the settings + selected
 * cases (spec §8, §16). Falls back to a link/summary when cases are empty or
 * the reply mode is link/summary only.
 */
export function buildPortfolioReply(input: BuildReplyInput): string {
  const { settings, cases } = input;
  const url = settings.portfolioSourceUrl || DEFAULT_PORTFOLIO_URL;

  if (settings.portfolioReplyMode === 'link_only') {
    return `Конечно. Портфолио можно посмотреть здесь: ${url}\nТам собраны сайты, CRM/кабинеты, AI-сервисы, mini apps и автоматизации.`;
  }

  const summary =
    `Да, конечно. Мы делаем сайты, CRM/кабинеты, AI-сервисы, mini apps и автоматизацию под бизнес.\n` +
    `Портфолио: ${url}`;

  if (settings.portfolioReplyMode === 'summary_and_link' || cases.length === 0) {
    const parts = [summary];
    if (settings.portfolioCtaAfterCases) parts.push(CTA_LINE);
    return parts.join('\n\n');
  }

  // relevant_cases_and_link
  const lines = formatCaseLines(cases, { includeTechStack: settings.portfolioIncludeTechStack });
  const parts = [
    `Да, конечно. Портфолио можно посмотреть здесь: ${url}`,
    `Из похожего по вашей задаче могу выделить:\n${lines}`,
  ];
  if (settings.portfolioCtaAfterCases) parts.push(CTA_LINE);
  return parts.join('\n\n');
}

// ---------------------------------------------------------------------------
// DB access (cached active list, CRUD, seed) — mirrors catalogService.
// ---------------------------------------------------------------------------
const CACHE_TTL_MS = 15_000;
let activeCache: { value: PortfolioCase[]; at: number } | null = null;

export function invalidatePortfolioCache(): void {
  activeCache = null;
}

export async function getActivePortfolioCases(): Promise<PortfolioCase[]> {
  const now = Date.now();
  if (activeCache && now - activeCache.at < CACHE_TTL_MS) return activeCache.value;
  try {
    const value = await prisma.portfolioCase.findMany({
      where: { isActive: true },
      orderBy: [{ isFeatured: 'desc' }, { sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
    activeCache = { value, at: now };
    return value;
  } catch (error) {
    logger.warn({ err: error instanceof Error ? error.message : error }, 'getActivePortfolioCases failed');
    return activeCache?.value ?? [];
  }
}

/** Load active cases and pick the most relevant ones (spec §6). */
export async function findRelevantCases(input: FindCasesInput): Promise<PortfolioCase[]> {
  const cases = await getActivePortfolioCases();
  return selectRelevantCases(cases, input) as PortfolioCase[];
}

export interface PortfolioListFilters {
  q?: string;
  status?: string; // active | hidden | all | public | demo | soon | private | nda | open_source
  service?: string;
  category?: string;
  take?: number;
  skip?: number;
}

export async function listPortfolioCases(
  filters: PortfolioListFilters = {},
): Promise<{ items: PortfolioCase[]; total: number }> {
  const take = Math.min(Math.max(Number(filters.take) || 24, 1), 200);
  const skip = Math.max(Number(filters.skip) || 0, 0);

  const where: Prisma.PortfolioCaseWhereInput = {};
  const status = filters.status || 'active';
  if (status === 'hidden') where.isActive = false;
  else if (status === 'all') {
    /* no filter */
  } else if (
    ['public', 'demo', 'soon', 'private', 'nda', 'open_source'].includes(status)
  ) {
    where.status = status;
  } else {
    where.isActive = true;
  }

  if (filters.service) where.services = { has: filters.service };
  if (filters.category) where.categories = { has: filters.category };
  if (filters.q?.trim()) {
    const q = filters.q.trim();
    where.OR = [
      { title: { contains: q, mode: 'insensitive' } },
      { subtitle: { contains: q, mode: 'insensitive' } },
      { description: { contains: q, mode: 'insensitive' } },
      { tags: { has: q } },
      { targetNiches: { has: q } },
      { services: { has: q } },
    ];
  }

  const [items, total] = await Promise.all([
    prisma.portfolioCase.findMany({
      where,
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      take,
      skip,
    }),
    prisma.portfolioCase.count({ where }),
  ]);
  return { items, total };
}

export type PortfolioCaseInput = Partial<Prisma.PortfolioCaseUncheckedCreateInput> & {
  title: string;
  description: string;
};

function slugify(input: string): string {
  const map: Record<string, string> = {
    а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y',
    к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f',
    х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
  };
  return (
    input
      .toLowerCase()
      .split('')
      .map((ch) => map[ch] ?? ch)
      .join('')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || `case-${Date.now()}`
  );
}

async function uniqueSlug(base: string, excludeId?: string): Promise<string> {
  let slug = base;
  let n = 1;
  while (n < 1000) {
    const existing = await prisma.portfolioCase.findFirst({
      where: { slug, ...(excludeId ? { id: { not: excludeId } } : {}) },
    });
    if (!existing) return slug;
    slug = `${base}-${++n}`;
  }
  return `${base}-${Date.now()}`;
}

export async function createPortfolioCase(input: PortfolioCaseInput): Promise<PortfolioCase> {
  const slug = await uniqueSlug(input.slug ? slugify(input.slug) : slugify(input.title));
  const created = await prisma.portfolioCase.create({ data: { ...input, slug } });
  invalidatePortfolioCache();
  return created;
}

export async function updatePortfolioCase(
  id: string,
  patch: Partial<Prisma.PortfolioCaseUncheckedUpdateInput>,
): Promise<PortfolioCase | null> {
  const data = { ...patch };
  if (typeof data.slug === 'string') data.slug = await uniqueSlug(slugify(data.slug), id);
  const updated = await prisma.portfolioCase.update({ where: { id }, data }).catch(() => null);
  invalidatePortfolioCache();
  return updated;
}

export async function duplicatePortfolioCase(id: string): Promise<PortfolioCase | null> {
  const src = await prisma.portfolioCase.findUnique({ where: { id } });
  if (!src) return null;
  const data = { ...src } as Record<string, unknown>;
  delete data.id;
  delete data.slug;
  delete data.createdAt;
  delete data.updatedAt;
  const created = await prisma.portfolioCase.create({
    data: {
      ...(data as Prisma.PortfolioCaseUncheckedCreateInput),
      title: `${src.title} (копия)`,
      slug: await uniqueSlug(`${slugify(src.title)}-copy`),
      isActive: false,
      isFeatured: false,
    },
  });
  invalidatePortfolioCache();
  return created;
}

/** Soft hide (spec §9): never hard-delete, so estimate/history references keep working. */
export async function archivePortfolioCase(id: string): Promise<boolean> {
  const done = await prisma.portfolioCase.update({ where: { id }, data: { isActive: false } }).catch(() => null);
  invalidatePortfolioCache();
  return Boolean(done);
}

// ---------------------------------------------------------------------------
// Seed data from example.com (spec §5). Idempotent upsert by slug.
// ---------------------------------------------------------------------------
export interface SeedCase {
  slug: string;
  title: string;
  subtitle: string;
  description: string;
  status: string;
  categories: string[];
  services: string[];
  targetNiches: string[];
  techStack: string[];
  whatDone: string[];
  businessValue?: string;
  safeToMention?: boolean;
  isFeatured?: boolean;
}

const SITE = 'https://example.com/';

export const PORTFOLIO_SEED_CASES: SeedCase[] = [
  {
    slug: 'nova-marketing-ai',
    title: 'Nova Marketing AI',
    subtitle: 'AI-платформа для маркетинга: генерация контента, аналитика, кабинет и интеграции.',
    description:
      'Демо-кейс. AI-платформа для маркетинга: генерация постов и контент-планов, SEO-материалы, конкурентный анализ, аналитика и кабинет управления контентом.',
    status: 'public',
    categories: ['AI', 'CRM', 'Automation', 'SaaS'],
    services: ['ai', 'automation', 'crm', 'saas', 'marketing'],
    targetNiches: ['marketing', 'saas', 'content', 'ai'],
    techStack: ['Next.js', 'TypeScript', 'NestJS', 'PostgreSQL', 'Prisma', 'Redis/BullMQ', 'AI/LLM'],
    whatDone: [
      'Продуктовая архитектура и личный кабинет',
      'Генерация контента и контент-стратегии',
      'Аналитика, интеграции, UI/UX сервиса',
    ],
    isFeatured: true,
  },
  {
    slug: 'orbit-social',
    title: 'Orbit',
    subtitle: 'Web-приложение / мини-соцсеть: лента, моменты, истории, чаты, профили, календарь встреч.',
    description:
      'Демо-кейс. Web-приложение / мини-соцсеть: лента, моменты, истории, чаты, профили, календарь встреч.',
    status: 'demo',
    categories: ['Web App', 'Social', 'Miniapp'],
    services: ['web', 'miniapp', 'saas'],
    targetNiches: ['social', 'community'],
    techStack: ['Next.js', 'TypeScript', 'Auth', 'Media upload', 'Storage', 'UI system'],
    whatDone: [
      'Продуктовая структура и экраны',
      'Личные кабинеты, feed/moments/chats',
      'UI/UX и подготовка к beta',
    ],
  },
  {
    slug: 'stroom-store',
    title: 'Stroom Store',
    subtitle: 'Интернет-магазин одежды: витрина, карточки товаров, заявки и автоматизация продаж.',
    description:
      'Демо-кейс. Интернет-магазин одежды: витрина, карточки товаров, заявки и автоматизация процессов под продажи.',
    status: 'public',
    categories: ['E-commerce', 'Brand', 'Automation'],
    services: ['ecommerce', 'catalog', 'web', 'automation'],
    targetNiches: ['fashion', 'retail', 'ecommerce'],
    techStack: [],
    whatDone: ['Сайт и витрина', 'Структура каталога', 'Формы и заявки', 'Автоматизация продаж'],
  },
  {
    slug: 'nutripath-landing',
    title: 'NutriPath',
    subtitle: 'Mobile-first лендинг для нутрициолога: оффер, форматы работы, доверие, запись на диагностику.',
    description:
      'Демо-кейс. Mobile-first лендинг для эксперта-нутрициолога: оффер, форматы работы, блоки доверия, запись на диагностику.',
    status: 'public',
    categories: ['Landing', 'Web', 'Mobile-first'],
    services: ['landing', 'web'],
    targetNiches: ['expert', 'nutrition', 'health'],
    techStack: ['HTML/CSS', 'Vercel'],
    whatDone: [
      'Mobile-first структура и визуал',
      'Оффер и блоки доверия',
      'CTA, адаптив, деплой',
    ],
  },
  {
    slug: 'mindful-landing',
    title: 'Mindful',
    subtitle: 'Сайт частной психологической практики: методы, дипломы, FAQ и запись через Telegram.',
    description:
      'Демо-кейс. Сайт частной практики эксперта: мягкая подача, методы, дипломы, FAQ и запись через Telegram.',
    status: 'public',
    categories: ['Landing', 'Web', 'Mobile-first'],
    services: ['landing', 'web'],
    targetNiches: ['expert', 'psychology', 'health'],
    techStack: ['HTML/CSS', 'Vercel'],
    whatDone: [
      'Структура и визуальный стиль',
      'Методы, дипломы, FAQ',
      'CTA в Telegram, адаптив, деплой',
    ],
  },
  {
    slug: 'homehub-marketplace',
    title: 'HomeHub',
    subtitle: 'Маркетплейс специалистов для квартиры и сделки: заявки, каталог, личный кабинет.',
    description:
      'Демо-кейс. Маркетплейс специалистов: риелторы, дизайнеры, строители, магазины, заявки и кабинет.',
    status: 'public',
    categories: ['Real Estate', 'Marketplace', 'CRM'],
    services: ['crm', 'web', 'marketplace', 'automation'],
    targetNiches: ['realestate', 'construction', 'services'],
    techStack: ['Next.js', 'API', 'forms', 'dashboard'],
    whatDone: ['UX-логика', 'Каталог специалистов и заявки', 'Личный кабинет, адаптив'],
  },
  {
    slug: 'studio-interior',
    title: 'Studio Interior',
    subtitle: 'Сайт дизайнера интерьеров: упаковка услуг, портфолио, SEO-подготовка, структура под заявки.',
    description:
      'Демо-кейс. Сайт дизайнера интерьеров: упаковка услуг, портфолио, презентация экспертизы, структура под заявки и SEO.',
    status: 'public',
    categories: ['Web', 'Design', 'SEO'],
    services: ['web', 'design', 'seo', 'landing'],
    targetNiches: ['design', 'interior', 'expert'],
    techStack: [],
    whatDone: ['Структура сайта и оффер', 'Блоки услуг и портфолио', 'Адаптив и SEO-подготовка'],
  },
  {
    slug: 'atlas-crm',
    title: 'Atlas CRM',
    subtitle: 'B2B SaaS/CRM для сервисного бизнеса: каталог, заявки, роли, документы, финансы, админ-панель.',
    description:
      'Демо-кейс. B2B-платформа: каталог, заявки, партнёры, CRM, документы, роли, финансы, админ-панель.',
    status: 'nda',
    categories: ['B2B SaaS', 'CRM', 'Catalog', 'NDA'],
    services: ['saas', 'crm', 'catalog', 'ecommerce', 'automation'],
    targetNiches: ['b2b', 'services'],
    techStack: ['Next.js', 'NestJS', 'Prisma', 'PostgreSQL', 'Redis', 'BullMQ', 'Docker', 'Playwright', 'Sentry'],
    whatDone: [
      'Архитектура SaaS',
      'Роли и доступы',
      'CRM, заявки и кабинеты, production-подготовка',
    ],
  },
  {
    slug: 'bistro-os',
    title: 'Bistro OS',
    subtitle: 'Система для ресторана: клиентский miniapp, онлайн-заказы, бронирования, CRM и админка.',
    description:
      'Демо-кейс. Система для ресторана: клиентский miniapp, онлайн-заказы, бронирования, бонусы, кабинеты персонала, CRM и админка.',
    status: 'nda',
    categories: ['Miniapp', 'CRM', 'NDA'],
    services: ['miniapp', 'crm', 'telegram', 'restaurant', 'web'],
    targetNiches: ['restaurant', 'food', 'hospitality'],
    techStack: ['Next.js', 'TypeScript', 'CRM', 'miniapp', 'Telegram/VK-ready', 'PostgreSQL', 'Prisma'],
    whatDone: [
      'Bistro OS и miniapp/PWA-логика',
      'CRM заказов и гостей',
      'Роли клиент/персонал/владелец/админ',
    ],
  },
  {
    slug: 'chiefbot-ai',
    title: 'ChiefBot',
    subtitle: 'AI Chief of Staff предпринимателя: фокус дня, сделки, follow-up, Telegram bot + Mini App.',
    description:
      'Демо-кейс. AI Chief of Staff предпринимателя: фокус дня, сделки, follow-up, контакты, контроль целей, Telegram bot + Mini App.',
    status: 'demo',
    categories: ['AI', 'Telegram', 'CRM', 'Agent'],
    services: ['ai', 'miniapp', 'telegram', 'agent', 'crm', 'automation'],
    targetNiches: ['entrepreneur', 'productivity', 'saas'],
    techStack: ['TypeScript', 'Vite Mini App', 'Telegram Bot', 'agent core', 'Docker'],
    whatDone: [
      'Продуктовая концепция и agent core',
      'Экраны mini app',
      'Zero-keys mock-mode и Telegram-бот',
    ],
    isFeatured: true,
  },
];

/** Idempotent upsert of the seed cases (spec §5). Safe to re-run. */
export async function upsertPortfolioCasesFromSeed(
  cases: SeedCase[] = PORTFOLIO_SEED_CASES,
): Promise<{ cases: number }> {
  for (const [i, c] of cases.entries()) {
    await prisma.portfolioCase.upsert({
      where: { slug: c.slug },
      create: {
        slug: c.slug,
        title: c.title,
        subtitle: c.subtitle,
        description: c.description,
        status: c.status,
        sourceUrl: SITE,
        categories: c.categories,
        tags: [],
        targetNiches: c.targetNiches,
        services: c.services,
        techStack: c.techStack,
        whatDone: c.whatDone,
        businessValue: c.businessValue ?? null,
        safeToMention: c.safeToMention ?? true,
        isFeatured: c.isFeatured ?? false,
        isActive: true,
        sortOrder: i,
        source: 'demo',
        lastSyncedAt: new Date(),
      },
      // Re-seed refreshes descriptive fields only; never clobber admin edits to
      // active/featured/safeToMention after first insert.
      update: {
        subtitle: c.subtitle,
        description: c.description,
        categories: c.categories,
        services: c.services,
        targetNiches: c.targetNiches,
        techStack: c.techStack,
        whatDone: c.whatDone,
        lastSyncedAt: new Date(),
      },
    });
  }
  invalidatePortfolioCache();
  return { cases: cases.length };
}

export async function seedPortfolioCases(): Promise<{ cases: number }> {
  return upsertPortfolioCasesFromSeed(PORTFOLIO_SEED_CASES);
}

/** Seed only when the catalog is empty (safe to call at startup). */
export async function ensurePortfolioSeeded(): Promise<void> {
  try {
    const count = await prisma.portfolioCase.count();
    if (count === 0) {
      const result = await seedPortfolioCases();
      logger.info(result, 'portfolio seeded (was empty)');
    }
  } catch (error) {
    logger.warn({ err: error instanceof Error ? error.message : error }, 'ensurePortfolioSeeded skipped');
  }
}
