import { z } from 'zod';

/**
 * Lead signals (roadmap §3). The classifier answers "what intent?"; the signal
 * extractor answers "what concrete sales signals are in this message?" — budget,
 * deadline, objections, buying signals, risks and which brief fields are still
 * missing. Hybrid: deterministic regex first, LLM only for ambiguity, always
 * validated by the Zod schema below.
 */

export const OBJECTION_TYPES = [
  'expensive',
  'thinking',
  'need_examples',
  'need_guarantee',
  'compare_competitors',
  'not_ready',
] as const;
export type ObjectionType = (typeof OBJECTION_TYPES)[number];

export const BUYING_SIGNALS = [
  'asks_price',
  'asks_payment',
  'ready_to_start',
  'asks_cases',
  'sent_brief',
  'sent_receipt',
] as const;
export type BuyingSignal = (typeof BUYING_SIGNALS)[number];

export const RISK_SIGNALS = ['angry', 'refund', 'legal', 'identity_question', 'unsafe', 'spam'] as const;
export type RiskSignal = (typeof RISK_SIGNALS)[number];

export const BudgetSignalSchema = z.object({
  raw: z.string(),
  min: z.number().nonnegative().optional(),
  max: z.number().nonnegative().optional(),
  confidence: z.number().min(0).max(1),
});
export type BudgetSignal = z.infer<typeof BudgetSignalSchema>;

export const DeadlineSignalSchema = z.object({
  raw: z.string(),
  urgency: z.enum(['low', 'medium', 'high']),
  confidence: z.number().min(0).max(1),
});
export type DeadlineSignal = z.infer<typeof DeadlineSignalSchema>;

export const LeadSignalsSchema = z.object({
  intent: z.string(),
  serviceSignals: z.array(z.string()).default([]),
  budget: BudgetSignalSchema.optional(),
  deadline: DeadlineSignalSchema.optional(),
  objections: z.array(z.enum(OBJECTION_TYPES)).default([]),
  buyingSignals: z.array(z.enum(BUYING_SIGNALS)).default([]),
  riskSignals: z.array(z.enum(RISK_SIGNALS)).default([]),
  missingFields: z.array(z.string()).default([]),
});
export type LeadSignals = z.infer<typeof LeadSignalsSchema>;
