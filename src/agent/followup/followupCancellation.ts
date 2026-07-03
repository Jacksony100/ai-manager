/**
 * Follow-up cancellation (roadmap §9). The actual queue-level cancellation lives
 * in messageQueue.cancelPendingFollowUps (called from the inbound handler on any
 * client message) and the worker-level shouldSkipStaleFollowUp. This module keeps
 * the policy in one named place: ANY inbound client message cancels every pending
 * reminder for that chat — the bot must never look like a CRM drip that keeps
 * firing after the client re-engaged.
 */
export function inboundCancelsFollowups(): boolean {
  return true;
}
