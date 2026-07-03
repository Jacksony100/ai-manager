import type { Brief } from '@prisma/client';
import { env } from '../config/env';

export const PRODUCTS = {
  audit_3000: {
    title: 'Аудит и разбор проекта',
    amount: 3000,
    currency: 'RUB',
    description: 'Короткий анализ сайта/идеи/воронки и рекомендации, что делать дальше.',
  },
  spec_10000: {
    title: 'ТЗ + структура проекта',
    amount: 10000,
    currency: 'RUB',
    description: 'Подробный бриф, структура сайта/CRM/бота, логика экранов и первый план работ.',
  },
  start_20000: {
    title: 'Старт разработки / бронь слота',
    amount: 20000,
    currency: 'RUB',
    description: 'Предоплата за старт работ, фиксация слота и начало проектирования.',
  },
} as const;

export type ProductCode = keyof typeof PRODUCTS;
export type Product = (typeof PRODUCTS)[ProductCode] & { code: ProductCode };

export interface OfferSelection {
  product: Product | null;
  humanNeeded: boolean;
  reason: string;
}

export function getProduct(code: ProductCode): Product {
  return { code, ...PRODUCTS[code] };
}

function briefCompleteness(brief: Partial<Brief>): number {
  const fields = [
    brief.niche,
    brief.task,
    brief.websiteOrSocials,
    brief.problem,
    brief.desiredResult,
    brief.timeline,
    brief.budget,
    brief.decisionMaker,
  ];
  return fields.filter((value) => typeof value === 'string' && value.trim()).length;
}

function mentionsBigBudget(text: string, thresholdRub: number): boolean {
  const normalized = text.toLowerCase().replace(/\s+/g, ' ');
  const matches = [...normalized.matchAll(/(\d+(?:[.,]\d+)?)\s*(к|k|тыс|руб|₽)?/g)];
  return matches.some((match) => {
    const base = Number(match[1].replace(',', '.'));
    const multiplier = match[2] && /к|k|тыс/.test(match[2]) ? 1000 : 1;
    return base * multiplier > thresholdRub;
  });
}

export function selectOffer(input: {
  brief?: Partial<Brief> | null;
  latestText?: string;
  paymentReady?: boolean;
  thresholdRub?: number;
}): OfferSelection {
  const latestText = input.latestText ?? '';
  const threshold = input.thresholdRub ?? env.BIG_OFFER_THRESHOLD_RUB;

  if (mentionsBigBudget(latestText, threshold)) {
    return { product: null, humanNeeded: true, reason: 'budget_or_complexity_above_threshold' };
  }

  if (/старт|начинать|запускаем|бронь|предоплат/i.test(latestText) || input.paymentReady) {
    const product = getProduct('start_20000');
    return product.amount > threshold
      ? { product: null, humanNeeded: true, reason: 'start_product_above_threshold' }
      : { product, humanNeeded: false, reason: 'ready_to_start' };
  }

  if (/тз|структур|план|прототип|логик/i.test(latestText)) {
    return { product: getProduct('spec_10000'), humanNeeded: false, reason: 'needs_structure' };
  }

  const completeness = briefCompleteness(input.brief ?? {});
  if (completeness < 4) {
    return { product: getProduct('audit_3000'), humanNeeded: false, reason: 'not_enough_inputs' };
  }

  return { product: getProduct('spec_10000'), humanNeeded: false, reason: 'brief_has_core_inputs' };
}
