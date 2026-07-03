import { describe, expect, it } from 'vitest';
import { shouldDebounceExistingJob, type DebounceJobView } from '../src/agent/humanizer';

/**
 * Burst debounce policy (spec §11.4, §29.4). Purpose-aware cancellation between a
 * pending job and an incoming one for the same chat.
 */
const chat = { chatId: '1', businessConnectionId: 'b' };
const job = (purpose: DebounceJobView['purpose']): DebounceJobView => ({ ...chat, purpose });

describe('shouldDebounceExistingJob', () => {
  it('a new reply cancels a pending reply', () => {
    expect(shouldDebounceExistingJob(job('reply'), job('reply'))).toBe(true);
    expect(shouldDebounceExistingJob(job('fixed_reply'), job('reply'))).toBe(true);
  });

  it('a new reply cancels a pending follow-up', () => {
    expect(shouldDebounceExistingJob(job('follow_up'), job('reply'))).toBe(true);
  });

  it('a pending brief analysis is protected from a normal reply (разбор not lost)', () => {
    expect(shouldDebounceExistingJob(job('brief_analysis'), job('reply'))).toBe(false);
    expect(shouldDebounceExistingJob(job('brief_analysis'), job('fixed_reply'))).toBe(false);
    // Only a newer brief_analysis replaces it.
    expect(shouldDebounceExistingJob(job('brief_analysis'), job('brief_analysis'))).toBe(true);
  });

  it('a follow-up never cancels a pending real reply', () => {
    expect(shouldDebounceExistingJob(job('reply'), job('follow_up'))).toBe(false);
    expect(shouldDebounceExistingJob(job('brief_analysis'), job('follow_up'))).toBe(false);
  });

  it('a payment job supersedes a pending reply', () => {
    expect(shouldDebounceExistingJob(job('reply'), job('payment'))).toBe(true);
  });

  it('a pending payment link is protected from a normal reply', () => {
    expect(shouldDebounceExistingJob(job('payment'), job('reply'))).toBe(false);
    expect(shouldDebounceExistingJob(job('payment'), job('follow_up'))).toBe(false);
    // Only a newer payment replaces it.
    expect(shouldDebounceExistingJob(job('payment'), job('payment'))).toBe(true);
  });

  it('never touches a different chat', () => {
    expect(shouldDebounceExistingJob({ chatId: '2', businessConnectionId: 'b', purpose: 'reply' }, job('reply'))).toBe(false);
    expect(shouldDebounceExistingJob({ chatId: '1', businessConnectionId: 'other', purpose: 'reply' }, job('reply'))).toBe(false);
  });
});
