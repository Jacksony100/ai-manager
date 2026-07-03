import { z } from 'zod';

/**
 * Dialog action plan (roadmap §1). The orchestrator answers "what should менеджер do
 * NOW in this dialog?" as a prioritized, typed plan. The reply generator and the
 * humanizer consume it; nothing here talks to the model or the DB (pure).
 */

export const DIALOG_ACTION_TYPES = [
  'acknowledge',
  'ask_qualification_questions',
  'ask_brief_fields',
  'send_brief_template',
  'analyze_uploaded_brief',
  'show_relevant_cases',
  'draft_estimate',
  'send_estimate',
  'handle_objection',
  'offer_payment',
  'send_payment_link',
  'request_receipt',
  'handoff_to_human',
  'schedule_follow_up',
  'soft_offtopic_bridge',
] as const;
export type DialogActionType = (typeof DIALOG_ACTION_TYPES)[number];

export const HUMANIZER_PLAN_SCENARIOS = ['quick', 'normal', 'complex', 'brief_docx', 'payment', 'offtopic', 'handoff'] as const;

export const DialogActionSchema = z.object({
  type: z.enum(DIALOG_ACTION_TYPES),
  priority: z.number(),
  reason: z.string(),
  payload: z.record(z.unknown()).optional(),
});
export type DialogAction = z.infer<typeof DialogActionSchema>;

export const DialogActionPlanSchema = z.object({
  leadId: z.string(),
  stage: z.string(),
  intent: z.string(),
  actions: z.array(DialogActionSchema),
  humanizer: z.object({
    scenario: z.enum(HUMANIZER_PLAN_SCENARIOS),
    shouldChunk: z.boolean(),
    allowLongThinkingPause: z.boolean(),
  }),
  safety: z.object({
    requiresHumanApproval: z.boolean(),
    reason: z.string().optional(),
  }),
});
export type DialogActionPlan = z.infer<typeof DialogActionPlanSchema>;

/** The single most important action to take (highest priority = lowest number). */
export function primaryAction(plan: DialogActionPlan): DialogAction | undefined {
  return [...plan.actions].sort((a, b) => a.priority - b.priority)[0];
}
