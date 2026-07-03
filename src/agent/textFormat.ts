/**
 * Normalize an outgoing client message to plain text: strip markdown emphasis
 * and headings, drop code fences/backticks, and replace long dashes (em/en/
 * horizontal) with a plain hyphen. Clients get clean text — no `**bold**`,
 * no `*`, no `—`. Deterministic, so it works regardless of what the LLM emits.
 * Pure; safe on URLs (only long dashes are touched, not regular '-').
 */
export function stripFormatting(text: string): string {
  let out = text;

  // Remove markdown emphasis markers (**, *, ***). Keeps the inner text.
  out = out.replace(/\*+/g, '');
  // Remove inline code / code-fence backticks.
  out = out.replace(/`+/g, '');
  // Strip leading heading hashes and blockquote markers at line start.
  out = out.replace(/^\s{0,3}#{1,6}\s+/gm, '');
  out = out.replace(/^\s{0,3}>\s?/gm, '');
  // Long dashes -> plain hyphen (em, en, horizontal bar, minus sign).
  out = out.replace(/[‒–—―−]/g, '-');

  // Tidy whitespace: trailing spaces and 3+ blank lines.
  out = out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n');
  return out.trim();
}

/**
 * Split a long reply into human-sized chunks (spec §9). Splits on paragraph, then
 * sentence, then hard length. Returns a single-element array when the text fits.
 * Pure.
 */
export function chunkMessage(text: string, maxLen: number): string[] {
  const trimmed = text.trim();
  if (maxLen <= 0 || trimmed.length <= maxLen) return [trimmed];

  const paragraphs = trimmed.split(/\n{2,}/);
  const chunks: string[] = [];
  let current = '';

  const push = (piece: string) => {
    if (!piece) return;
    if (!current) current = piece;
    else if (current.length + piece.length + 2 <= maxLen) current = `${current}\n\n${piece}`;
    else {
      chunks.push(current);
      current = piece;
    }
  };

  for (const para of paragraphs) {
    if (para.length <= maxLen) {
      push(para);
      continue;
    }
    // Paragraph itself too long → split by sentences, then hard-slice.
    const sentences = para.match(/[^.!?…]+[.!?…]*\s*/g) ?? [para];
    let buf = '';
    for (const s of sentences) {
      if (s.length > maxLen) {
        if (buf) {
          push(buf.trim());
          buf = '';
        }
        for (let i = 0; i < s.length; i += maxLen) push(s.slice(i, i + maxLen).trim());
      } else if ((buf + s).length <= maxLen) {
        buf += s;
      } else {
        push(buf.trim());
        buf = s;
      }
    }
    if (buf.trim()) push(buf.trim());
  }
  if (current) chunks.push(current);
  return chunks.filter(Boolean);
}
