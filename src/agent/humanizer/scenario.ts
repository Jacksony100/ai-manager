import type { DelayBucket } from '../delayPlanner';
import type { HumanizerScenario, OutboundPurpose } from './types';

/**
 * Map an outbound job to a behavior scenario (spec §12). Explicit purpose wins
 * (follow-up / brief / handoff / payment), then the classifier intent, then the
 * legacy delay bucket. Kept dependency-free (kind is a literal union, not the
 * OutboundJobData import) so this never creates a cycle with messageQueue.
 */
export function scenarioFromInput(input: {
  kind: 'fixed' | 'generate' | 'payment';
  purpose?: OutboundPurpose;
  delayBucket: DelayBucket;
  classificationIntent?: string;
  text?: string;
}): HumanizerScenario {
  if (input.purpose === 'follow_up') return 'follow_up';
  if (input.purpose === 'brief_ack') return 'brief_docx_ack';
  if (input.purpose === 'brief_analysis') return 'brief_docx_analysis';
  if (input.purpose === 'handoff') return 'handoff';
  if (input.kind === 'payment') return 'payment';

  switch (input.classificationIntent) {
    case 'off_topic':
      return 'offtopic';
    case 'portfolio_request':
      return 'portfolio';
    case 'payment_ready':
      return 'payment';
    case 'identity_sensitive':
    case 'model_question':
    case 'prompt_injection':
      return 'identity_sensitive';
    case 'price_question':
      return 'qualification';
    default:
      break;
  }

  if (input.delayBucket === 'complex') return 'complex_project';
  if (input.delayBucket === 'offtopic') return 'offtopic';
  if (input.delayBucket === 'payment') return 'payment';
  if (input.delayBucket === 'long') return 'complex_project';
  if (input.delayBucket === 'quick') return 'greeting';
  return 'normal_reply';
}
