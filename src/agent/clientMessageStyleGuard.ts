/**
 * Strict style guard for outgoing CLIENT messages (spec §2, §14). A superset of
 * the older `stripFormatting`: on top of removing markdown emphasis, headings and
 * long dashes, it also drops decorative divider lines and flattens markdown
 * tables. It is careful NOT to touch links, money amounts or dates — only
 * formatting is removed. Pure and deterministic; the admin/manager UI keeps
 * markdown, this only applies to what the client actually receives.
 */

export interface AiStyleOptions {
  /** Replace em/en/horizontal dashes with a plain hyphen. */
  noLongDash: boolean;
  /** Remove markdown bold/italic (`*`, `**`), backticks, headings, blockquotes. */
  noMarkdownBold: boolean;
  /** Remove decorative "***", "---", "===", "•••" separator lines. */
  noDecorativeStars: boolean;
}

export const DEFAULT_AI_STYLE: AiStyleOptions = {
  noLongDash: true,
  noMarkdownBold: true,
  noDecorativeStars: true,
};

const DIVIDER_LINE = /^\s*[-=_~*#•·—–‐-―─-╿]{3,}\s*$/;
const TABLE_SEPARATOR = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/;

/** Flatten markdown tables to plain "cell - cell" lines (only when it IS a table). */
function flattenTables(text: string): string {
  const lines = text.split('\n');
  if (!lines.some((l) => TABLE_SEPARATOR.test(l))) return text;
  const out: string[] = [];
  for (const line of lines) {
    if (TABLE_SEPARATOR.test(line)) continue; // drop the |---|---| divider row
    if (/^\s*\|.*\|\s*$/.test(line)) {
      // Keep interior empty cells (they carry positional meaning: dropping a
      // blank "Скидка" column would shift "Цена" under it). Only outer empties
      // from the leading/trailing pipes are trimmed away.
      const cells = line
        .trim()
        .replace(/^\||\|$/g, '')
        .split('|')
        .map((c) => c.trim());
      out.push(cells.join(' - '));
    } else {
      out.push(line);
    }
  }
  return out.join('\n');
}

function removeDividerLines(text: string): string {
  return text
    .split('\n')
    .filter((line) => !DIVIDER_LINE.test(line))
    .join('\n');
}

/**
 * Sanitize a client-facing message. Defaults to all rules on (the client channel
 * default per spec §2). Never alters URLs, sums or dates.
 */
export function sanitizeClientMessage(
  text: string,
  options: Partial<AiStyleOptions> = {},
): string {
  const o = { ...DEFAULT_AI_STYLE, ...options };
  let out = text ?? '';

  if (o.noMarkdownBold || o.noDecorativeStars) {
    // Emphasis + code markers (keeps inner text). Then leading headings/quotes.
    out = out.replace(/\*+/g, '').replace(/`+/g, '');
    out = out.replace(/^\s{0,3}#{1,6}\s+/gm, '');
    out = out.replace(/^\s{0,3}>\s?/gm, '');
  }
  if (o.noLongDash) {
    out = out.replace(/[‒–—―−]/g, '-');
  }

  // Markdown tables are never sent to a client (spec §2).
  out = flattenTables(out);

  if (o.noDecorativeStars) {
    out = removeDividerLines(out);
  }

  // Tidy whitespace: trailing spaces and 3+ blank lines.
  out = out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n');
  return out.trim();
}
