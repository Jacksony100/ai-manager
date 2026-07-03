import type { BudgetSignal } from './types';

/**
 * Budget parser (roadmap §3). Deterministic, Cyrillic-safe. Handles the common
 * Russian ways a client states money: «20к», «100 000», «бюджет 200к», ranges
 * («50-100к», «от 50 до 100к»), and bounds («до 300к», «от 50к», «тысяч 20»).
 */

const THOUSAND = /^(к|k|тыс|т)/i;
const MILLION = /^(млн|миллион|кк|kk|лям)/i;

function toNumber(numStr: string): number | null {
  const cleaned = numStr.replace(/[\s]/g, '').replace(',', '.');
  const n = Number.parseFloat(cleaned);
  return Number.isFinite(n) ? n : null;
}

function applyMultiplier(n: number, suffix: string): number {
  if (MILLION.test(suffix)) return Math.round(n * 1_000_000);
  if (THOUSAND.test(suffix)) return Math.round(n * 1_000);
  return Math.round(n);
}

// The short к/k thousand-suffix needs a trailing boundary so it does not swallow
// the leading к of a following Cyrillic word («1500 клиентов» must NOT be 1500к).
const AMOUNT =
  '(\\d[\\d\\s\\u00a0.,]*)\\s*(кк|kk|к(?![а-яёa-z])|k(?![a-z])|тыс[а-яё]*|млн|миллион[а-яё]*|лям[а-яё]*|руб[а-яё]*|₽|\\$|€)?';

export function parseBudget(text: string): BudgetSignal | undefined {
  const lower = text.toLowerCase();
  const hasMoneyCue =
    /бюджет|руб|₽|\$|€|евро|доллар|тыс|млн|миллион|лям|\d\s*[кk]|ценник|прайс|за\s+сколько|сколько\s+стоит|сколько\s+будет|уложит|в\s+пределах/i.test(
      lower,
    ) || /\d[\d\s]{3,}/.test(lower);
  if (!hasMoneyCue) return undefined;

  // 1) Range: «от 50 до 100к» / «50-100к» / «50 – 100 тыс».
  const range = lower.match(
    new RegExp(`(?:от\\s*)?${AMOUNT}\\s*(?:до|[-–—])\\s*${AMOUNT}`, 'i'),
  );
  if (range) {
    const [, aNum, aSuf, bNum, bSuf] = range;
    const a = toNumber(aNum);
    const b = toNumber(bNum);
    if (a != null && b != null) {
      // «50-100к»: only the second amount carries the suffix — apply it to both.
      const min = applyMultiplier(a, aSuf || bSuf || '');
      const max = applyMultiplier(b, bSuf || aSuf || '');
      // A suffix-less small range («от 1500 до 3000 клиентов») is not a budget.
      if (aSuf || bSuf || Math.max(min, max) >= 5000) {
        return { raw: range[0].trim(), min: Math.min(min, max), max: Math.max(min, max), confidence: 0.75 };
      }
    }
  }

  // 2) «тысяч 20» / «тыс 20» (multiplier before the number).
  const preMult = lower.match(/(тысяч|тыс|млн|миллион[а-яё]*|лям[а-яё]*)\s*(\d[\d\s.,]*)/i);
  if (preMult) {
    const n = toNumber(preMult[2]);
    if (n != null) {
      const value = applyMultiplier(n, /млн|миллион|лям/i.test(preMult[1]) ? 'млн' : 'к');
      return { raw: preMult[0].trim(), min: value, max: value, confidence: 0.7 };
    }
  }

  // A suffix-less number is only a budget when it is genuinely large (>= 5000).
  // This rejects a bare calendar year («до 2025 года») and small counts («до 1500
  // клиентов») that would otherwise be persisted as a false budget.
  const okBare = (n: number, suffix: string | undefined): boolean => Boolean(suffix) || n >= 5000;

  // 3) Bound: «до 300к» (max) or «от 50к» (min).
  const upto = lower.match(new RegExp(`до\\s*${AMOUNT}`, 'i'));
  if (upto && upto[1]) {
    const n = toNumber(upto[1]);
    if (n != null && okBare(n, upto[2])) return { raw: upto[0].trim(), max: applyMultiplier(n, upto[2] ?? ''), confidence: 0.7 };
  }
  const from = lower.match(new RegExp(`от\\s*${AMOUNT}`, 'i'));
  if (from && from[1]) {
    const n = toNumber(from[1]);
    if (n != null && okBare(n, from[2])) return { raw: from[0].trim(), min: applyMultiplier(n, from[2] ?? ''), confidence: 0.7 };
  }

  // 4) Single amount with a multiplier/currency, or a bare large number.
  const single = lower.match(new RegExp(AMOUNT, 'i'));
  if (single && single[1]) {
    const n = toNumber(single[1]);
    const suffix = single[2] ?? '';
    if (n != null && okBare(n, suffix)) {
      const value = applyMultiplier(n, suffix);
      const confidence = suffix ? 0.65 : 0.45;
      return { raw: single[0].trim(), min: value, max: value, confidence };
    }
  }

  return undefined;
}
