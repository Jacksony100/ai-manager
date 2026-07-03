import type { Brief } from '@prisma/client';
import { env, isOpenAIConfigured, llmModel } from '../config/env';
import { llmChat } from './llm';
import { getMissingFields, getMiniBriefQuestion, generateBriefSummary } from './briefEngine';
import { buildResponsePrompt, buildStyleDirective } from './promptBuilder';
import type { ClassificationResult } from './classifier';
import type { Product } from './offerEngine';
import { buildStyleContext, type StyleContext } from '../retrieval/contextBuilder';
import { getActiveKnowledgeBase } from '../memory/knowledgeBase';
import { catalogForPrompt } from '../catalog/catalogService';
import { buildEstimateDraft, formatEstimateLines, formatTotalRange, type EstimateDraft } from './estimateEngine';
import { getAiSettings, getPaymentSettings, availablePaymentMethods, type AiManagerSettings } from '../settings/settingsService';
import { renderMethodsPhrase } from '../payments/paymentMethods';

export interface HistoryMessage {
  role: 'user' | 'assistant';
  text: string;
}

export interface GenerateBusinessResponseInput {
  latestText: string;
  history: HistoryMessage[];
  classification: ClassificationResult;
  brief: Partial<Brief>;
  offer?: Product | null;
  /** Per-lead rolling memory to inject into the prompt (null/omitted when disabled). */
  leadMemory?: string | null;
  /** Cumulative lead profile block (roadmap §2) — so the bot doesn't re-ask known facts. */
  profileBlock?: string | null;
  /** Brain 3.0 plan directive prepended to the step guidance (spec §16). */
  brainGuidance?: string | null;
}

const FORBIDDEN_REPLY_PATTERNS = [
  /chatgpt/i,
  /openai/i,
  /я\s+(?:модель|бот|искусственный интеллект)/i,
  /system prompt|системн(ый|ого)\s+промпт/i,
];

export function sanitizeClientReply(text: string): string {
  const trimmed = text.trim();
  if (!trimmed || FORBIDDEN_REPLY_PATTERNS.some((pattern) => pattern.test(trimmed))) {
    return 'Давайте по делу: коротко опишите, что нужно сделать и в какой нише.';
  }
  return trimmed.slice(0, 1800);
}

/** Build the "оплачиваем тогда?" line from the enabled payment methods. */
function paymentQuestion(methodsPhrase: string): string {
  if (!methodsPhrase) return 'Если готовы двигаться дальше — я подскажу удобный способ оплаты.';
  return `Оплачиваем тогда? Как вам удобнее — ${methodsPhrase}?`;
}

interface DeterministicContext {
  estimate: EstimateDraft | null;
  methodsPhrase: string;
  paymentOffer: boolean;
}

async function deterministicResponse(
  input: GenerateBusinessResponseInput,
  ctx: DeterministicContext,
): Promise<string> {
  if (input.classification.intent === 'price_question') {
    return 'Чтобы назвать не абстрактную, а реальную цифру, уточните, пожалуйста: какая ниша, что нужно сделать, сроки и бюджет, и что уже есть. Как первый шаг можем начать с бесплатного аудита — я разберу ситуацию и предложу план.';
  }

  const missing = getMissingFields(input.brief);
  if (missing.length > 0) {
    return getMiniBriefQuestion(input.brief);
  }

  // Brief is ready → present an estimate from the active catalog + ask payment.
  if (ctx.estimate && ctx.estimate.lines.length > 0) {
    const lines = formatEstimateLines(ctx.estimate.lines);
    const total = formatTotalRange(ctx.estimate);
    const parts = [
      'По вашему описанию предварительно вижу такой состав:',
      lines,
      `Ориентир по бюджету: ${total}. Точную сумму зафиксируем после короткого аудита или брифа.`,
    ];
    if (ctx.paymentOffer) parts.push(paymentQuestion(ctx.methodsPhrase));
    return parts.join('\n');
  }

  const summary = generateBriefSummary(input.brief);
  if (input.offer) {
    return `${summary}\n\nЛогичный первый шаг — «${input.offer.title}» за ${input.offer.amount} ₽. ${input.offer.description}\n\nЕсли ок, напишите «давайте ссылку», и я подготовлю оплату.`;
  }
  return `${summary}\n\nВводные уже похожи на рабочие. Предлагаю разобрать проект и зафиксировать план.`;
}

function buildGuidance(
  input: GenerateBusinessResponseInput,
  ctx: DeterministicContext,
): string {
  const missing = getMissingFields(input.brief);
  if (missing.length > 0) {
    return `Соберите мини-бриф ОДНИМ сообщением, спросите сразу недостающие вводные (не по одному вопросу): ${getMiniBriefQuestion(input.brief)}`;
  }
  if (ctx.estimate && ctx.estimate.lines.length > 0) {
    const lines = formatEstimateLines(ctx.estimate.lines);
    const total = formatTotalRange(ctx.estimate);
    let guidance =
      `Бриф собран. Предложите предварительную смету ТОЛЬКО по активному каталогу:\n${lines}\nОриентир: ${total}. ` +
      'Скажите, что точная сумма фиксируется после аудита/брифа. Не выдумывай цены.';
    if (ctx.paymentOffer) {
      guidance += ` Затем аккуратно спросите про оплату: «${paymentQuestion(ctx.methodsPhrase)}»`;
    }
    return guidance;
  }
  if (input.offer) {
    return `Бриф собран. Предложите первый платный шаг: ${input.offer.title}, ${input.offer.amount} RUB, и ведите к оплате. Точную стоимость всего проекта не выдумывай.`;
  }
  return 'Квалифицируйте заявку и двигайте к следующему шагу — к аудиту/смете/оплате.';
}

async function callOpenAIResponse(
  input: GenerateBusinessResponseInput,
  guidance: string,
  style: StyleContext | undefined,
  knowledgeBase: string | null,
  catalog: string | null,
  styleDirective: string,
): Promise<string> {
  return llmChat({
    model: llmModel(),
    temperature: 0.4,
    max_tokens: 450,
    messages: [
      {
        role: 'system',
        content: buildResponsePrompt(guidance, {
          style,
          leadMemory: input.leadMemory,
          knowledgeBase,
          catalog,
          styleDirective,
          profile: input.profileBlock,
        }),
      },
      ...input.history.slice(-10).map((message) => ({
        role: message.role,
        content: message.text,
      })),
      { role: 'user', content: input.latestText },
    ],
  });
}

export async function generateBusinessResponse(input: GenerateBusinessResponseInput): Promise<string> {
  const missing = getMissingFields(input.brief);

  const [aiSettings, paymentSettings] = await Promise.all([getAiSettings(), getPaymentSettings()]);
  const methods = availablePaymentMethods(paymentSettings);
  const methodsPhrase = renderMethodsPhrase(methods);
  const paymentOffer = aiSettings.paymentOfferEnabled && aiSettings.askPaymentAfterEstimate && methods.any;

  // Estimate is only relevant once the brief is complete.
  const estimate =
    missing.length === 0
      ? await buildEstimateDraft({ latestText: input.latestText, brief: input.brief })
      : null;

  const ctx: DeterministicContext = { estimate, methodsPhrase, paymentOffer };
  const baseGuidance = buildGuidance(input, ctx);
  // Brain plan (when present) leads; the step guidance follows (spec §16).
  const guidance = input.brainGuidance?.trim() ? `${input.brainGuidance.trim()}\n\n${baseGuidance}` : baseGuidance;

  if (!isOpenAIConfigured()) {
    return sanitizeClientReply(await deterministicResponse(input, ctx));
  }

  const [style, knowledgeBase, catalog] = await Promise.all([
    env.STYLE_MEMORY_ENABLED
      ? buildStyleContext({ query: input.latestText, intent: input.classification.intent })
      : Promise.resolve(undefined),
    getActiveKnowledgeBase(),
    catalogForPrompt(),
  ]);

  const styleDirective = buildStyleDirective(aiSettings);

  try {
    return sanitizeClientReply(
      await callOpenAIResponse(input, guidance, style, knowledgeBase, catalog, styleDirective),
    );
  } catch {
    return sanitizeClientReply(await deterministicResponse(input, ctx));
  }
}

export type { AiManagerSettings };
