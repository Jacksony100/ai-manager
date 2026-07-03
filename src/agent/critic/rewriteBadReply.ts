import { env } from '../../config/env';
import { sanitizeClientMessage } from '../clientMessageStyleGuard';
import { humanizeText } from '../humanizer/humanizeText';

/**
 * Deterministic light rewrite (roadmap §4). Not an LLM rewrite — a safe cleanup:
 * strip markdown/long-dash via the client style guard, de-robotize via
 * humanizeText (canned openers/closers, sycophancy, corporate filler; gated by
 * REPLY_HUMANIZE_ENABLED), and trim an over-long reply to a sentence boundary
 * near the limit so a CTA is not cut mid word. Dependency free and instant.
 */
export function lightRewrite(text: string, opts: { maxLen?: number } = {}): string {
  const maxLen = opts.maxLen ?? 650;
  const sanitized = sanitizeClientMessage(text);
  const out = env.REPLY_HUMANIZE_ENABLED ? humanizeText(sanitized) : sanitized;
  if (out.length <= maxLen) return out;

  // Keep whole sentences up to the limit; never drop the final question/CTA if
  // it fits on its own, so the reply still leads somewhere.
  const sentences = out.match(/[^.!?…]+[.!?…]*/g) ?? [out];
  let kept = '';
  for (const s of sentences) {
    if ((kept + s).trim().length > maxLen) break;
    kept += s;
  }
  kept = kept.trim();
  const lastQuestion = sentences.filter((s) => s.includes('?')).pop()?.trim();
  if (lastQuestion && !kept.includes(lastQuestion) && (kept.length + lastQuestion.length + 1) <= maxLen + 120) {
    kept = `${kept} ${lastQuestion}`.trim();
  }
  return kept || out.slice(0, maxLen).trim();
}
