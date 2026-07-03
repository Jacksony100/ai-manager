/**
 * Small shared helper used by both telegramParser and textFormats. Kept in its
 * own module so the two parsers don't form an import cycle.
 *
 * Telegram exports put the sender's FULL display name in `from` (e.g.
 * "менеджер Иванов" / "менеджер И."), so a bare alias like "менеджер" must match as a
 * whole word inside the name — not only the whole string. Single-character
 * aliases (e.g. "Я") match the whole string only, to avoid false positives.
 * `\b` is ASCII-only and never sees a Cyrillic boundary, so use \p{L}/\p{N}.
 */
function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function detectOwner(senderName: string | null, ownerAliases: string[]): boolean {
  if (!senderName) return false;
  const normalized = senderName.trim().toLowerCase();
  if (!normalized) return false;

  return ownerAliases.some((rawAlias) => {
    const a = rawAlias.trim().toLowerCase().replace(/^@/, '');
    if (!a) return false;
    if (normalized === a || normalized === `@${a}`) return true;
    if (a.length < 2) return false; // 1-char aliases: whole-string only
    return new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegex(a)}(?![\\p{L}\\p{N}])`, 'u').test(normalized);
  });
}
