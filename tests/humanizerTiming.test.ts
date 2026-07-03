import { describe, expect, it } from 'vitest';
import {
  buildHumanizerConfig,
  planHumanizerQueueDelayMs,
  planQuietWindowMs,
  type HumanizerConfig,
} from '../src/agent/humanizer';

/**
 * Humanizer timing model (spec §9, §29.1). Ranges jitter, so we assert bounds.
 * Night slowdown is disabled in these configs so results are wall-clock stable.
 */
function cfg(over: Partial<HumanizerConfig> = {}): HumanizerConfig {
  return { ...buildHumanizerConfig(null), nightSlowdownEnabled: false, ...over };
}

describe('planHumanizerQueueDelayMs', () => {
  it('off / instant → 0', () => {
    expect(planHumanizerQueueDelayMs({ scenario: 'normal_reply', config: cfg({ mode: 'off' }) })).toBe(0);
    expect(
      planHumanizerQueueDelayMs({ scenario: 'normal_reply', config: cfg(), answerSpeedMode: 'instant' }),
    ).toBe(0);
  });

  it('payment (balanced) answers faster than a complex project', () => {
    const payment = planHumanizerQueueDelayMs({ scenario: 'payment', config: cfg(), text: 'давай ссылку' });
    const complex = planHumanizerQueueDelayMs({ scenario: 'complex_project', config: cfg(), text: 'сайт под ключ' });
    expect(payment).toBeLessThanOrEqual(20_000); // payment is capped
    expect(complex).toBeGreaterThanOrEqual(35_000);
    expect(payment).toBeLessThan(complex);
  });

  it('custom mode respects the operator min/max', () => {
    const ms = planHumanizerQueueDelayMs({
      scenario: 'normal_reply',
      config: cfg({ customMinMs: 5_000, customMaxMs: 8_000 }),
      answerSpeedMode: 'custom',
      text: 'x',
    });
    expect(ms).toBeGreaterThanOrEqual(5_000);
    expect(ms).toBeLessThanOrEqual(8_000);
  });

  it('night slowdown stretches the delay', () => {
    const night = new Date('2026-07-03T02:00:00+03:00'); // 02:00 Moscow
    const day = new Date('2026-07-03T14:00:00+03:00');
    const config = cfg({ nightSlowdownEnabled: true });
    // Compare guaranteed minimums (greeting balanced [4000,14000] → night ×1.8).
    const nightMin = planHumanizerQueueDelayMs({ scenario: 'greeting', config, now: night });
    const dayVal = planHumanizerQueueDelayMs({ scenario: 'greeting', config, now: day });
    expect(nightMin).toBeGreaterThanOrEqual(Math.round(4_000 * 1.8));
    expect(dayVal).toBeGreaterThanOrEqual(4_000);
  });
});

describe('planQuietWindowMs', () => {
  const base = { scenario: 'normal_reply' as const, mode: 'balanced' as const, minMs: 2_500, maxMs: 9_000 };

  it('grows with the burst count', () => {
    const burst = planQuietWindowMs({ ...base, text: 'нужен нормальный сайт для доставки', recentInboundCount: 5 });
    // 5 × 1200 capped at 5000 added on top of the min.
    expect(burst).toBeGreaterThanOrEqual(2_500 + 5_000);
  });

  it('adds time when the message looks unfinished', () => {
    const incomplete = planQuietWindowMs({ ...base, text: 'нужен сайт и', recentInboundCount: 0 });
    expect(incomplete).toBeGreaterThanOrEqual(2_500 + 4_000);
  });

  it('payment gets only a token wait', () => {
    const q = planQuietWindowMs({ ...base, scenario: 'payment', text: 'давай ссылку', recentInboundCount: 3 });
    expect(q).toBeLessThanOrEqual(2_500);
  });

  it('off mode → 0', () => {
    expect(planQuietWindowMs({ ...base, mode: 'off', text: 'привет', recentInboundCount: 3 })).toBe(0);
  });
});
