import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * REPLY_HUMANIZE_ENABLED kill-switch. On by default: the Reply Critic de-robotizes
 * generated text and the response prompt carries the human-voice directive. When
 * explicitly disabled, both fall back to raw (still safety-validated) behavior.
 */

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

const SYCOPHANTIC = 'Отличный вопрос! Давай сделаем сайт, дам вилку после аудита.';

describe('REPLY_HUMANIZE_ENABLED', () => {
  it('default (unset) → true: the critic strips the canned opener', async () => {
    vi.resetModules();
    const { reviewReply } = await import('../src/agent/critic/replyCritic');
    const r = reviewReply({ draft: SYCOPHANTIC });
    expect(r.safeText.startsWith('Давай сделаем сайт')).toBe(true);
    expect(r.safeText).not.toMatch(/Отличный вопрос/);
  });

  it('=false → the critic leaves the raw model text (no de-robotizing)', async () => {
    vi.resetModules();
    vi.stubEnv('REPLY_HUMANIZE_ENABLED', 'false');
    const { reviewReply } = await import('../src/agent/critic/replyCritic');
    const r = reviewReply({ draft: SYCOPHANTIC });
    expect(r.safeText).toBe(SYCOPHANTIC);
  });

  it('default → the response prompt carries the human-voice directive', async () => {
    vi.resetModules();
    const { buildResponsePrompt } = await import('../src/agent/promptBuilder');
    expect(buildResponsePrompt('шаг')).toMatch(/КАК ПИСАТЬ ЖИВО/);
  });

  it('=false → the human-voice directive is omitted from the prompt', async () => {
    vi.resetModules();
    vi.stubEnv('REPLY_HUMANIZE_ENABLED', 'false');
    const { buildResponsePrompt } = await import('../src/agent/promptBuilder');
    expect(buildResponsePrompt('шаг')).not.toMatch(/КАК ПИСАТЬ ЖИВО/);
  });
});
