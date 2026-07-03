import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { runScenario, type Scenario } from '../src/testing/scenarioRunner';
import { assertScenario } from '../src/testing/scenarioAssertions';

/**
 * Scenario Simulator (roadmap §14, §25.10). Every fixture must pass its
 * assertions — this is the automated version of Igor's manual eyeball test.
 */
const FIX_DIR = path.join(process.cwd(), 'src', 'testing', 'fixtures');
const scenarios = readdirSync(FIX_DIR)
  .filter((f) => f.endsWith('.json'))
  .map((f) => JSON.parse(readFileSync(path.join(FIX_DIR, f), 'utf8')) as Scenario);

describe('Scenario Simulator', () => {
  it('ships at least the key scenario types', () => {
    expect(scenarios.length).toBeGreaterThanOrEqual(4);
    expect(scenarios.map((s) => s.name)).toEqual(expect.arrayContaining(['burst_barbershop', 'price_landing', 'legal_handoff']));
  });

  for (const scenario of scenarios) {
    it(`${scenario.name} passes its assertions`, () => {
      const report = runScenario(scenario);
      const outcome = assertScenario(report, scenario.assertions);
      // Surface the concrete failures in the assertion message.
      expect(outcome.failures, outcome.failures.join(' | ')).toEqual([]);
    });
  }

  it('burst: only the final message of a burst produces a reply', () => {
    const burst = scenarios.find((s) => s.name === 'burst_barbershop')!;
    const report = runScenario(burst);
    expect(report.turns.filter((t) => t.producedReply)).toHaveLength(1);
    expect(report.turns[report.turns.length - 1].producedReply).toBe(true);
  });
});
