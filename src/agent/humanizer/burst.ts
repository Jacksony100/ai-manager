import { isProtectedPurpose, type OutboundPurpose } from './types';

/**
 * Burst debounce policy (spec §11). The old debounce removed every pending job
 * for a chat; that is too blunt once follow-ups and payment links share the
 * queue. This decides, per pair, whether an existing pending job should be
 * cancelled by an incoming one. Structural view (chatId/bcid/purpose) so
 * messageQueue can pass its OutboundJobData without a cycle.
 */

export interface DebounceJobView {
  chatId: string;
  businessConnectionId: string;
  purpose?: OutboundPurpose;
}

export function shouldDebounceExistingJob(existing: DebounceJobView, incoming: DebounceJobView): boolean {
  if (existing.chatId !== incoming.chatId) return false;
  if (existing.businessConnectionId !== incoming.businessConnectionId) return false;

  const incomingPurpose = incoming.purpose ?? 'reply';
  const existingPurpose = existing.purpose ?? 'reply';

  // A payment link the client is waiting for, or an already-parsed brief
  // analysis, is never cancelled by anything but a newer job of the SAME purpose.
  if (isProtectedPurpose(existingPurpose)) {
    return existingPurpose === incomingPurpose;
  }

  // Any new real reply cancels a pending reminder.
  if (existingPurpose === 'follow_up' && incomingPurpose !== 'follow_up') return true;

  // A follow-up must not cancel a normal (or protected) response.
  if (incomingPurpose === 'follow_up' && existingPurpose !== 'follow_up') return false;

  // A new normal reply replaces a previous normal/fixed/brief-ack reply. A pending
  // brief_analysis and a payment link are protected (handled above) and are NOT
  // cancelled — the client gets an additional reply instead of losing them.
  if (incomingPurpose === 'reply' || incomingPurpose === 'fixed_reply') {
    return ['reply', 'fixed_reply', 'brief_ack'].includes(existingPurpose);
  }

  // A payment job supersedes a pending normal reply (before the link is created).
  if (incomingPurpose === 'payment') {
    return ['reply', 'fixed_reply'].includes(existingPurpose);
  }

  return existingPurpose === incomingPurpose;
}
