import type { Brief } from '@prisma/client';
import { prisma } from '../db/prisma';
import { logger } from '../utils/logger';
import {
  formatServicePrice,
  getActiveServices,
  getFreeAuditService,
  type ServiceWithCategory,
} from '../catalog/catalogService';

/**
 * Estimate engine (spec §4): pick 1–3 relevant active services from the catalog
 * and assemble a preliminary, multi-line quote with a total range. Persisted as
 * an Estimate + EstimateLine[] so the admin can review/edit/send it.
 */

export interface DraftLine {
  serviceId?: string;
  title: string;
  description?: string;
  quantity: number;
  priceFrom: number;
  priceTo?: number | null;
  fixedPrice?: number | null;
}

export interface EstimateDraft {
  lines: DraftLine[];
  totalFrom: number;
  totalTo: number | null;
  currency: string;
}

// keyword → service slug affinity (lightweight scorer; the LLM prompt also gets
// the full catalog, this just drives the deterministic/persisted estimate).
const KEYWORD_SLUGS: Array<{ re: RegExp; slugs: string[] }> = [
  { re: /лендинг|landing|одностранич/i, slugs: ['landing'] },
  { re: /большой сайт|многостранич|10.?15|корпоратив|продающий сайт/i, slugs: ['big-site'] },
  { re: /\bсайт\b|веб.?сайт|website/i, slugs: ['landing', 'big-site'] },
  { re: /ai.?виджет|виджет на сайт|чат.?виджет/i, slugs: ['ai-widget'] },
  { re: /ai.?менеджер|менеджер продаж|бот продаж|ассистент продаж/i, slugs: ['ai-sales-manager'] },
  { re: /\bcrm\b|срм|админк|учёт заявок|учет заявок/i, slugs: ['crm-admin'] },
  { re: /mini app|мини.?апп|telegram|телеграм|\bvk\b|\bбот\b/i, slugs: ['telegram-mini-app'] },
  { re: /юkassa|юкасса|yookassa|онлайн.?оплат|платёжн|платежн|эквайринг/i, slugs: ['yookassa-integration'] },
  { re: /мойсклад|yclients|интеграц|\bapi\b|синхрон/i, slugs: ['moysklad-yclients-integration'] },
  { re: /поддержк|доработк|сопровожд/i, slugs: ['tech-support'] },
];

function scoreServices(text: string, services: ServiceWithCategory[]): ServiceWithCategory[] {
  const scores = new Map<string, number>();
  for (const { re, slugs } of KEYWORD_SLUGS) {
    if (re.test(text)) for (const slug of slugs) scores.set(slug, (scores.get(slug) ?? 0) + 1);
  }
  return services
    .filter((s) => scores.has(s.slug))
    .sort((a, b) => (scores.get(b.slug) ?? 0) - (scores.get(a.slug) ?? 0));
}

function lineFromService(s: ServiceWithCategory): DraftLine {
  return {
    serviceId: s.id,
    title: s.title,
    description: s.shortDescription || undefined,
    quantity: 1,
    priceFrom: s.priceType === 'free' || s.isAuditFree ? 0 : s.fixedPrice ?? s.priceFrom ?? 0,
    priceTo: s.priceTo ?? null,
    fixedPrice: s.fixedPrice ?? null,
  };
}

function computeTotals(lines: DraftLine[]): { totalFrom: number; totalTo: number | null } {
  let totalFrom = 0;
  let totalTo = 0;
  let hasUpper = false;
  for (const l of lines) {
    const qty = Math.max(1, l.quantity || 1);
    const from = (l.fixedPrice ?? l.priceFrom ?? 0) * qty;
    const to = (l.fixedPrice ?? l.priceTo ?? l.priceFrom ?? 0) * qty;
    totalFrom += from;
    totalTo += to;
    if (l.priceTo != null && l.fixedPrice == null) hasUpper = true;
  }
  return { totalFrom, totalTo: hasUpper && totalTo > totalFrom ? totalTo : null };
}

/**
 * Build a draft (no persistence): pick up to `max` relevant services (falling
 * back to featured/active ones), prepend the free audit when available.
 */
export async function buildEstimateDraft(input: {
  latestText?: string;
  brief?: Partial<Brief> | null;
  max?: number;
  includeAudit?: boolean;
}): Promise<EstimateDraft> {
  const services = await getActiveServices();
  const max = input.max ?? 3;
  const text = [input.latestText, input.brief?.task, input.brief?.niche, input.brief?.desiredResult]
    .filter(Boolean)
    .join(' ');

  let picked = scoreServices(text, services).slice(0, max);
  if (picked.length === 0) {
    // No keyword match — recommend the featured paid services as a starting point.
    picked = services.filter((s) => !s.isAuditFree && s.priceType !== 'free').slice(0, Math.min(2, max));
  }

  const lines: DraftLine[] = [];
  if (input.includeAudit !== false) {
    const audit = await getFreeAuditService();
    if (audit && !picked.some((p) => p.id === audit.id)) lines.push(lineFromService(audit));
  }
  for (const s of picked) lines.push(lineFromService(s));

  const { totalFrom, totalTo } = computeTotals(lines);
  return { lines, totalFrom, totalTo, currency: 'RUB' };
}

/** Persist a draft as an Estimate + lines for a lead. */
export async function draftEstimateForLead(input: {
  leadId: string;
  latestText?: string;
  brief?: Partial<Brief> | null;
}): Promise<{ id: string; draft: EstimateDraft } | null> {
  try {
    const draft = await buildEstimateDraft({ latestText: input.latestText, brief: input.brief });
    if (draft.lines.length === 0) return null;
    const estimate = await prisma.estimate.create({
      data: {
        leadId: input.leadId,
        status: 'draft',
        source: 'ai',
        totalFrom: draft.totalFrom,
        totalTo: draft.totalTo,
        currency: draft.currency,
        lines: {
          create: draft.lines.map((l, i) => ({
            serviceId: l.serviceId ?? null,
            title: l.title,
            description: l.description ?? null,
            quantity: l.quantity,
            priceFrom: l.priceFrom,
            priceTo: l.priceTo ?? null,
            fixedPrice: l.fixedPrice ?? null,
            sortOrder: i,
          })),
        },
      },
    });
    return { id: estimate.id, draft };
  } catch (error) {
    logger.warn({ err: error instanceof Error ? error.message : error, leadId: input.leadId }, 'draftEstimateForLead failed');
    return null;
  }
}

/**
 * Persist ONE draft estimate per lead (best-effort, for the admin to review).
 * No-op when the lead already has a non-cancelled estimate.
 */
export async function ensureLeadEstimate(input: {
  leadId: string;
  latestText?: string;
  brief?: Partial<Brief> | null;
}): Promise<void> {
  try {
    const existing = await prisma.estimate.findFirst({
      where: { leadId: input.leadId, status: { notIn: ['cancelled', 'rejected'] } },
      select: { id: true },
    });
    if (existing) return;
    await draftEstimateForLead(input);
  } catch (error) {
    logger.warn({ err: error instanceof Error ? error.message : error, leadId: input.leadId }, 'ensureLeadEstimate failed');
  }
}

function fmtRub(value: number): string {
  // Group thousands with a regular space (locale-free → deterministic).
  return String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

/** "{estimate_lines}" — one plain line per estimate item. */
export function formatEstimateLines(lines: DraftLine[]): string {
  return lines
    .map((l) => {
      let price: string;
      if (l.fixedPrice != null && l.fixedPrice > 0) price = `${fmtRub(l.fixedPrice)} ₽`;
      else if (l.fixedPrice === 0 || l.priceFrom === 0) price = 'бесплатно';
      else if (l.priceTo != null && l.priceTo > l.priceFrom) price = `${fmtRub(l.priceFrom)}–${fmtRub(l.priceTo)} ₽`;
      else price = `от ${fmtRub(l.priceFrom)} ₽`;
      const qty = l.quantity > 1 ? ` x${l.quantity}` : '';
      return `- ${l.title}${qty}: ${price}`;
    })
    .join('\n');
}

/** "{total_range}" — a compact overall budget guide. */
export function formatTotalRange(draft: Pick<EstimateDraft, 'totalFrom' | 'totalTo'>): string {
  if (draft.totalFrom <= 0 && !draft.totalTo) return 'уточним после аудита';
  if (draft.totalTo != null && draft.totalTo > draft.totalFrom) {
    return `${fmtRub(draft.totalFrom)}–${fmtRub(draft.totalTo)} ₽`;
  }
  return `от ${fmtRub(draft.totalFrom)} ₽`;
}

export { formatServicePrice };
