import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { runScenario, type Scenario } from '../src/testing/scenarioRunner';
import { assertScenario } from '../src/testing/scenarioAssertions';

/**
 * Offline scenario simulator (roadmap §14). Runs every fixture through the
 * deterministic pipeline and asserts the "живой + помнящий + ведущий" behavior —
 * so Igor's manual bugs get caught in CI, not by eye. No DB / Redis / LLM.
 *
 *   npm run sim:scenarios
 */
const FIX_DIR = path.join(process.cwd(), 'src', 'testing', 'fixtures');

function loadScenarios(): Scenario[] {
  return readdirSync(FIX_DIR)
    .filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(readFileSync(path.join(FIX_DIR, f), 'utf8')) as Scenario);
}

function main(): void {
  let failures = 0;
  for (const scenario of loadScenarios()) {
    const report = runScenario(scenario);
    const outcome = assertScenario(report, scenario.assertions);
    if (outcome.passed) {
      console.log(`PASS  ${scenario.name}`);
    } else {
      failures += 1;
      console.log(`FAIL  ${scenario.name}`);
      for (const failure of outcome.failures) console.log(`        - ${failure}`);
    }
  }
  console.log(`\n${failures === 0 ? 'ALL SCENARIOS PASS' : `${failures} scenario(s) failed`}`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
