import type { Prisma, ServiceCategory, ServiceProduct } from '@prisma/client';
import { prisma } from '../db/prisma';
import { logger } from '../utils/logger';
import { getProduct, PRODUCTS, type ProductCode } from '../agent/offerEngine';

/**
 * Admin-managed services / товарки catalog (spec §3). The AI uses ONLY active,
 * non-archived services from here — this replaces the old hardcoded PRODUCTS as
 * the source of truth for recommendations and estimates. The legacy 3-step paid
 * ladder (audit/ТЗ/старт) is kept as a payment fallback for back-compat.
 */

export type ServiceWithCategory = ServiceProduct & { category: ServiceCategory | null };

/** A thing we can actually charge for (unified across legacy PRODUCTS + catalog). */
export interface PayableProduct {
  code: string;
  title: string;
  amountRub: number;
  currency: string;
  description: string;
  serviceId?: string;
}

const PRICE_CACHE_TTL_MS = 15_000;
let activeCache: { value: ServiceWithCategory[]; at: number } | null = null;

export function invalidateCatalogCache(): void {
  activeCache = null;
}

function fmtRub(value: number): string {
  // Group thousands with a regular space (locale-free → deterministic).
  return String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

/** Human-readable price label for a service, respecting its priceType. */
export function formatServicePrice(s: Pick<ServiceProduct, 'priceType' | 'priceFrom' | 'priceTo' | 'fixedPrice' | 'isAuditFree'>): string {
  const cur = '₽';
  if (s.isAuditFree || s.priceType === 'free') return 'бесплатно';
  if (s.priceType === 'fixed' && s.fixedPrice != null) return `${fmtRub(s.fixedPrice)} ${cur}`;
  if (s.priceType === 'range' && s.priceFrom != null) {
    return `${fmtRub(s.priceFrom)}–${fmtRub(s.priceTo ?? s.priceFrom)} ${cur}`;
  }
  if (s.priceType === 'from' && s.priceFrom != null) return `от ${fmtRub(s.priceFrom)} ${cur}`;
  if (s.priceType === 'custom') return 'по запросу';
  if (s.fixedPrice != null) return `${fmtRub(s.fixedPrice)} ${cur}`;
  if (s.priceFrom != null) return `от ${fmtRub(s.priceFrom)} ${cur}`;
  return 'по запросу';
}

/** Positive RUB amount a service can be charged for, or null (free/custom/0). */
export function payableAmount(
  s: Pick<ServiceProduct, 'priceType' | 'priceFrom' | 'fixedPrice' | 'isAuditFree'>,
): number | null {
  if (s.isAuditFree || s.priceType === 'free' || s.priceType === 'custom') return null;
  const amount = s.fixedPrice ?? s.priceFrom ?? null;
  return amount && amount > 0 ? amount : null;
}

export async function getActiveServices(): Promise<ServiceWithCategory[]> {
  const now = Date.now();
  if (activeCache && now - activeCache.at < PRICE_CACHE_TTL_MS) return activeCache.value;
  try {
    const value = (await prisma.serviceProduct.findMany({
      where: { isActive: true, archivedAt: null },
      orderBy: [{ isFeatured: 'desc' }, { sortOrder: 'asc' }, { createdAt: 'asc' }],
      include: { category: true },
    })) as ServiceWithCategory[];
    activeCache = { value, at: now };
    return value;
  } catch (error) {
    logger.warn({ err: error instanceof Error ? error.message : error }, 'getActiveServices failed');
    return activeCache?.value ?? [];
  }
}

/** The active free-audit service (explicit id from settings, else first flagged). */
export async function getFreeAuditService(preferredId?: string | null): Promise<ServiceWithCategory | null> {
  const services = await getActiveServices();
  if (preferredId) {
    const byId = services.find((s) => s.id === preferredId);
    if (byId) return byId;
  }
  return services.find((s) => s.isAuditFree || s.priceType === 'free') ?? null;
}

/**
 * Compact catalog block for the AI prompt. Active services only — so the model
 * can recommend/estimate from the real, current catalog and never invent or
 * resurrect a disabled offer.
 */
export async function catalogForPrompt(limit = 40): Promise<string> {
  const services = await getActiveServices();
  if (services.length === 0) return '';
  const lines = services.slice(0, limit).map((s) => {
    const cat = s.category?.title ? ` [${s.category.title}]` : '';
    const price = formatServicePrice(s);
    const desc = s.shortDescription ? ` — ${s.shortDescription}` : '';
    return `- ${s.title}${cat}: ${price}${desc}`;
  });
  return lines.join('\n').slice(0, 4000);
}

/**
 * Resolve a payable product by code. Legacy PRODUCTS keys resolve to the fixed
 * ladder; otherwise a service slug/id resolves to its payable amount (or null
 * when the service is free / custom / zero-priced and can't be charged).
 */
export async function resolvePayableProduct(code: string): Promise<PayableProduct | null> {
  if (code in PRODUCTS) {
    const p = getProduct(code as ProductCode);
    return { code, title: p.title, amountRub: p.amount, currency: p.currency, description: p.description };
  }
  try {
    const svc = await prisma.serviceProduct.findFirst({ where: { OR: [{ slug: code }, { id: code }] } });
    if (!svc) return null;
    const amount = payableAmount(svc);
    if (amount == null) return null;
    return {
      code: svc.slug,
      title: svc.title,
      amountRub: amount,
      currency: svc.currency,
      description: svc.shortDescription,
      serviceId: svc.id,
    };
  } catch (error) {
    logger.warn({ err: error instanceof Error ? error.message : error, code }, 'resolvePayableProduct failed');
    return null;
  }
}

// ---------------------------------------------------------------------------
// Admin CRUD / listing
// ---------------------------------------------------------------------------
export interface ServiceListFilters {
  q?: string;
  categoryId?: string;
  status?: 'active' | 'hidden' | 'archived' | 'all';
  priceType?: string;
  auditFree?: boolean;
  payableOnline?: boolean;
  niche?: string;
  take?: number;
  skip?: number;
}

export async function listServices(filters: ServiceListFilters = {}): Promise<{ items: ServiceWithCategory[]; total: number }> {
  const take = Math.min(Math.max(Number(filters.take) || 24, 1), 200);
  const skip = Math.max(Number(filters.skip) || 0, 0);

  const where: Prisma.ServiceProductWhereInput = {};
  if (filters.status === 'archived') where.archivedAt = { not: null };
  else if (filters.status === 'hidden') Object.assign(where, { isActive: false, archivedAt: null });
  else if (filters.status === 'all') {
    /* no status filter */
  } else Object.assign(where, { isActive: true, archivedAt: null });

  if (filters.categoryId) where.categoryId = filters.categoryId;
  if (filters.priceType) where.priceType = filters.priceType as Prisma.ServiceProductWhereInput['priceType'];
  if (filters.auditFree !== undefined) where.isAuditFree = filters.auditFree;
  if (filters.payableOnline !== undefined) where.paymentEnabled = filters.payableOnline;
  if (filters.niche) where.targetNiches = { has: filters.niche };
  if (filters.q?.trim()) {
    const q = filters.q.trim();
    where.OR = [
      { title: { contains: q, mode: 'insensitive' } },
      { shortDescription: { contains: q, mode: 'insensitive' } },
      { tags: { has: q } },
      { targetNiches: { has: q } },
    ];
  }

  const [items, total] = await Promise.all([
    prisma.serviceProduct.findMany({
      where,
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      include: { category: true },
      take,
      skip,
    }) as Promise<ServiceWithCategory[]>,
    prisma.serviceProduct.count({ where }),
  ]);
  return { items, total };
}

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
      .slice(0, 60) || `service-${Date.now()}`
  );
}

async function uniqueSlug(base: string, excludeId?: string): Promise<string> {
  let slug = base;
  let n = 1;
  // Bounded loop: catalogs are small; a handful of collisions at most.
  while (n < 1000) {
    const existing = await prisma.serviceProduct.findFirst({ where: { slug, ...(excludeId ? { id: { not: excludeId } } : {}) } });
    if (!existing) return slug;
    slug = `${base}-${++n}`;
  }
  return `${base}-${Date.now()}`;
}

export type ServiceInput = Partial<Prisma.ServiceProductUncheckedCreateInput> & { title: string };

export async function createService(input: ServiceInput): Promise<ServiceWithCategory> {
  const slug = await uniqueSlug(input.slug ? slugify(input.slug) : slugify(input.title));
  const created = await prisma.serviceProduct.create({
    data: { ...input, slug },
    include: { category: true },
  });
  invalidateCatalogCache();
  return created as ServiceWithCategory;
}

export async function updateService(id: string, patch: Partial<Prisma.ServiceProductUncheckedUpdateInput>): Promise<ServiceWithCategory | null> {
  const data = { ...patch };
  if (typeof data.slug === 'string') data.slug = await uniqueSlug(slugify(data.slug), id);
  const updated = await prisma.serviceProduct
    .update({ where: { id }, data, include: { category: true } })
    .catch(() => null);
  invalidateCatalogCache();
  return updated as ServiceWithCategory | null;
}

export async function duplicateService(id: string): Promise<ServiceWithCategory | null> {
  const src = await prisma.serviceProduct.findUnique({ where: { id } });
  if (!src) return null;
  const data = { ...src } as Record<string, unknown>;
  delete data.id;
  delete data.slug;
  delete data.createdAt;
  delete data.updatedAt;
  const created = await prisma.serviceProduct.create({
    data: {
      ...(data as Prisma.ServiceProductUncheckedCreateInput),
      title: `${src.title} (копия)`,
      slug: await uniqueSlug(`${slugify(src.title)}-copy`),
      isActive: false,
      isFeatured: false,
    },
    include: { category: true },
  });
  invalidateCatalogCache();
  return created as ServiceWithCategory;
}

export async function archiveService(id: string): Promise<boolean> {
  const done = await prisma.serviceProduct
    .update({ where: { id }, data: { archivedAt: new Date(), isActive: false } })
    .catch(() => null);
  invalidateCatalogCache();
  return Boolean(done);
}

export async function reorderServices(order: Array<{ id: string; sortOrder: number }>): Promise<void> {
  await prisma.$transaction(
    order.map((o) => prisma.serviceProduct.update({ where: { id: o.id }, data: { sortOrder: o.sortOrder } })),
  );
  invalidateCatalogCache();
}

export async function listCategories(): Promise<ServiceCategory[]> {
  try {
    return await prisma.serviceCategory.findMany({ orderBy: { sortOrder: 'asc' } });
  } catch (error) {
    logger.warn({ err: error instanceof Error ? error.message : error }, 'listCategories failed');
    return [];
  }
}

// ---------------------------------------------------------------------------
// Seed data (spec §3) — idempotent upsert by slug.
// ---------------------------------------------------------------------------
const SEED_CATEGORIES: Array<{ slug: string; title: string; emoji: string }> = [
  { slug: 'audit', title: 'Бесплатный аудит', emoji: '🔍' },
  { slug: 'websites', title: 'Лендинги и сайты', emoji: '🖥️' },
  { slug: 'crm', title: 'CRM и админки', emoji: '📊' },
  { slug: 'ai', title: 'AI-виджеты и AI-менеджеры', emoji: '🤖' },
  { slug: 'miniapps', title: 'Telegram/VK/Max mini app', emoji: '📱' },
  { slug: 'integrations', title: 'Интеграции и автоматизации', emoji: '🔗' },
  { slug: 'support', title: 'Поддержка и доработки', emoji: '🛠️' },
  { slug: 'design', title: 'Дизайн и упаковка', emoji: '🎨' },
  { slug: 'marketing', title: 'Контент/маркетинг', emoji: '📣' },
  { slug: 'custom', title: 'Индивидуальная разработка', emoji: '⚙️' },
];

interface SeedService {
  slug: string;
  title: string;
  categorySlug: string;
  shortDescription: string;
  priceType: 'free' | 'fixed' | 'from' | 'range' | 'custom';
  priceFrom?: number;
  isAuditFree?: boolean;
  isFeatured?: boolean;
  included: string[];
  timelineText?: string;
}

const SEED_SERVICES: SeedService[] = [
  {
    slug: 'free-audit', title: 'Бесплатный аудит проекта', categorySlug: 'audit', priceType: 'free',
    isAuditFree: true, isFeatured: true,
    shortDescription: 'Анализ сайта/процесса/CRM/воронки, список проблем, рекомендации, план внедрения.',
    included: ['Анализ сайта/процесса/CRM/воронки', 'Список проблем', 'Рекомендации', 'План внедрения'],
    timelineText: '1–2 дня',
  },
  {
    slug: 'landing', title: 'Лендинг под ключ', categorySlug: 'websites', priceType: 'from', priceFrom: 20000,
    shortDescription: 'Дизайн, адаптивная вёрстка, формы, базовая аналитика, подключение домена/хостинга.',
    included: ['Дизайн', 'Адаптивная вёрстка', 'Формы', 'Базовая аналитика', 'Подключение домена/хостинга'],
    timelineText: '5–10 дней',
  },
  {
    slug: 'big-site', title: 'Большой продающий сайт 10–15 экранов', categorySlug: 'websites', priceType: 'from', priceFrom: 45000,
    shortDescription: 'Упаковка, структура, блоки доверия, FAQ, отзывы, кейсы, формы, SEO-база.',
    included: ['Упаковка и структура', 'Блоки доверия, FAQ, отзывы, кейсы', 'Формы', 'SEO-база'],
    timelineText: '2–4 недели',
  },
  {
    slug: 'ai-widget', title: 'AI-виджет на сайт', categorySlug: 'ai', priceType: 'from', priceFrom: 35000, isFeatured: true,
    shortDescription: 'Виджет, база знаний, ограничения по теме сайта, сбор лидов, передача заявки менеджеру.',
    included: ['Виджет на сайт', 'База знаний', 'Ограничения по теме', 'Сбор лидов', 'Передача заявки менеджеру'],
    timelineText: '1–2 недели',
  },
  {
    slug: 'ai-sales-manager', title: 'AI-менеджер продаж', categorySlug: 'ai', priceType: 'from', priceFrom: 50000, isFeatured: true,
    shortDescription: 'Общение с клиентами, квалификация, рекомендации услуг, смета, передача менеджеру.',
    included: ['Общение с клиентами', 'Квалификация', 'Рекомендации услуг', 'Смета', 'Передача менеджеру'],
    timelineText: '2–3 недели',
  },
  {
    slug: 'crm-admin', title: 'CRM/админ-панель под бизнес', categorySlug: 'crm', priceType: 'from', priceFrom: 80000,
    shortDescription: 'Роли, клиенты, заявки, статусы, услуги, оплаты, аналитика, настройки.',
    included: ['Роли и доступы', 'Клиенты и заявки', 'Статусы', 'Услуги и оплаты', 'Аналитика и настройки'],
    timelineText: '3–6 недель',
  },
  {
    slug: 'telegram-mini-app', title: 'Telegram mini app / бот', categorySlug: 'miniapps', priceType: 'from', priceFrom: 60000,
    shortDescription: 'Каталог, заявки, личный кабинет, уведомления, интеграции.',
    included: ['Каталог', 'Заявки', 'Личный кабинет', 'Уведомления', 'Интеграции'],
    timelineText: '3–5 недель',
  },
  {
    slug: 'yookassa-integration', title: 'Интеграция ЮKassa', categorySlug: 'integrations', priceType: 'from', priceFrom: 20000,
    shortDescription: 'Платёжные ссылки, статусы, webhooks, страницы успеха/ошибки, админка оплат.',
    included: ['Платёжные ссылки', 'Статусы и webhooks', 'Страницы успеха/ошибки', 'Админка оплат'],
    timelineText: '4–7 дней',
  },
  {
    slug: 'moysklad-yclients-integration', title: 'Интеграция МойСклад/YCLIENTS/API', categorySlug: 'integrations', priceType: 'from', priceFrom: 35000,
    shortDescription: 'Синхронизация данных, заявки, товары/услуги, клиенты, статусы.',
    included: ['Синхронизация данных', 'Заявки', 'Товары/услуги', 'Клиенты и статусы'],
    timelineText: '1–2 недели',
  },
  {
    slug: 'tech-support', title: 'Техническая поддержка проекта', categorySlug: 'support', priceType: 'from', priceFrom: 15000,
    shortDescription: 'Мониторинг, мелкие доработки, исправления, консультации. Цена в месяц.',
    included: ['Мониторинг', 'Мелкие доработки', 'Исправления', 'Консультации'],
    timelineText: 'ежемесячно',
  },
];

/** Idempotent seed of categories + services (upsert by slug). Safe to re-run. */
export async function seedCatalog(): Promise<{ categories: number; services: number }> {
  const catIdBySlug = new Map<string, string>();
  for (const [i, c] of SEED_CATEGORIES.entries()) {
    const row = await prisma.serviceCategory.upsert({
      where: { slug: c.slug },
      create: { slug: c.slug, title: c.title, emoji: c.emoji, sortOrder: i },
      update: { title: c.title, emoji: c.emoji },
    });
    catIdBySlug.set(c.slug, row.id);
  }
  for (const [i, s] of SEED_SERVICES.entries()) {
    const categoryId = catIdBySlug.get(s.categorySlug) ?? null;
    await prisma.serviceProduct.upsert({
      where: { slug: s.slug },
      create: {
        slug: s.slug,
        title: s.title,
        categoryId,
        shortDescription: s.shortDescription,
        priceType: s.priceType,
        priceFrom: s.priceFrom ?? null,
        isAuditFree: s.isAuditFree ?? false,
        isFeatured: s.isFeatured ?? false,
        isActive: true,
        sortOrder: i,
        included: s.included,
        timelineText: s.timelineText ?? null,
        currency: 'RUB',
      },
      // Update only descriptive fields on re-seed; never clobber admin edits to
      // price/active/featured after first insert would be surprising, so we keep
      // it conservative and refresh only the category link + description.
      update: { categoryId, shortDescription: s.shortDescription },
    });
  }
  invalidateCatalogCache();
  return { categories: SEED_CATEGORIES.length, services: SEED_SERVICES.length };
}

/** Seed only when the catalog is empty (safe to call at startup). */
export async function ensureCatalogSeeded(): Promise<void> {
  try {
    const count = await prisma.serviceProduct.count();
    if (count === 0) {
      const result = await seedCatalog();
      logger.info(result, 'catalog seeded (was empty)');
    }
  } catch (error) {
    logger.warn({ err: error instanceof Error ? error.message : error }, 'ensureCatalogSeeded skipped');
  }
}
