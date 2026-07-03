import { redactText } from '../ingestion/redaction';

/**
 * Pure hygiene pass over retrieved RAG context before it enters the prompt:
 *   1. re-redact (defense in depth — a redaction miss at import time must not
 *      leak PII/secrets from an old chat into a live reply);
 *   2. drop exact/near-duplicate examples (same normalized text) so the prompt
 *      isn't padded with N copies of the same reply;
 *   3. drop style chunks that merely repeat an example's owner reply.
 * Kept dependency-light and side-effect-free so it can be unit tested in
 * isolation from the DB and the embeddings API.
 */
export interface HygieneExample {
  userMessage: string;
  ownerReply: string;
}

export interface HygieneChunk {
  title: string | null;
  content: string;
}

/** Normalized signature for near-duplicate detection: case/whitespace-insensitive prefix. */
export function fingerprint(text: string): string {
  return text.toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 120);
}

export function redactRetrievedText(text: string): string {
  return redactText(text, 'high').text;
}

export function hygieneStyleContext(
  examples: HygieneExample[],
  chunks: HygieneChunk[],
  redact: boolean,
): { examples: HygieneExample[]; styleChunks: HygieneChunk[] } {
  const cleanExamples: HygieneExample[] = [];
  const seenExamples = new Set<string>();
  const replyFingerprints = new Set<string>();

  for (const example of examples) {
    const userMessage = redact ? redactRetrievedText(example.userMessage) : example.userMessage;
    const ownerReply = redact ? redactRetrievedText(example.ownerReply) : example.ownerReply;
    if (!userMessage.trim() || !ownerReply.trim()) continue;
    // Dedup on the ORIGINAL (pre-redaction) text: two distinct examples that
    // differ only in a PII value (which both redact to the same placeholder)
    // must not be collapsed into one.
    const key = `${fingerprint(example.userMessage)}␟${fingerprint(example.ownerReply)}`;
    if (seenExamples.has(key)) continue;
    seenExamples.add(key);
    // The chunk-vs-reply compare below runs on redacted content, so this stays
    // on the redacted reply text.
    replyFingerprints.add(fingerprint(ownerReply));
    cleanExamples.push({ userMessage, ownerReply });
  }

  const cleanChunks: HygieneChunk[] = [];
  const seenChunks = new Set<string>();

  for (const chunk of chunks) {
    const content = redact ? redactRetrievedText(chunk.content) : chunk.content;
    if (!content.trim()) continue;
    const fp = fingerprint(content);
    if (seenChunks.has(fp) || replyFingerprints.has(fp)) continue;
    seenChunks.add(fp);
    cleanChunks.push({ title: chunk.title, content });
  }

  return { examples: cleanExamples, styleChunks: cleanChunks };
}
