import { createHash } from 'node:crypto';

export type RedactLevel = 'low' | 'medium' | 'high';

export type RedactionFindingType =
  | 'private_key'
  | 'jwt'
  | 'payment'
  | 'token'
  | 'secret'
  | 'password'
  | 'card'
  | 'phone'
  | 'email'
  | 'address'
  | 'personal';

export interface RedactionFinding {
  type: RedactionFindingType;
  placeholder: string;
  valueHash: string;
}

export interface RedactionResult {
  text: string;
  findings: RedactionFinding[];
}

const LEVEL_RANK: Record<RedactLevel, number> = { low: 0, medium: 1, high: 2 };

// Findings that strongly indicate a secret/PII leak (used for safety scoring).
const SEVERE_TYPES: ReadonlySet<RedactionFindingType> = new Set([
  'private_key',
  'jwt',
  'payment',
  'token',
  'secret',
  'password',
  'card',
  'personal',
]);

export function hashValue(value: string): string {
  return createHash('sha256').update(value.trim()).digest('hex').slice(0, 32);
}

export function luhnValid(rawDigits: string): boolean {
  const digits = rawDigits.replace(/\D/g, '');
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let d = digits.charCodeAt(i) - 48;
    if (d < 0 || d > 9) return false;
    if (alt) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    alt = !alt;
  }
  return sum % 10 === 0;
}

interface Rule {
  type: RedactionFindingType;
  placeholder: string;
  minLevel: RedactLevel;
  regex: RegExp;
  /** Return false to leave the match untouched (e.g. a non-Luhn digit run). */
  accept?: (match: string, ...groups: string[]) => boolean;
  /** Build the replacement string; defaults to the placeholder. */
  build?: (match: string, ...groups: string[]) => string;
}

const SECRET_ENV_KEY = /(KEY|TOKEN|SECRET|PASS|PWD|API|DSN|CREDENTIAL|PRIVATE|AUTH|ACCESS)/;

const RULES: Rule[] = [
  {
    type: 'private_key',
    placeholder: '[PRIVATE_KEY]',
    minLevel: 'low',
    regex: /-----BEGIN[A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END[A-Z0-9 ]*PRIVATE KEY-----/g,
  },
  {
    type: 'jwt',
    placeholder: '[JWT]',
    minLevel: 'low',
    regex: /\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{4,}\b/g,
  },
  {
    type: 'payment',
    placeholder: '[PAYMENT_LINK]',
    minLevel: 'medium',
    regex:
      /\bhttps?:\/\/[^\s)]*\b(?:yookassa|yoomoney|qiwi|stripe|paypal|tinkoff|sberbank|robokassa|cloudpayments|paymaster|nowpayments|payanyway)\b[^\s)]*/gi,
  },
  {
    type: 'payment',
    placeholder: '[PAYMENT_LINK]',
    minLevel: 'medium',
    regex: /\bhttps?:\/\/[^\s)]*\/(?:pay|payment|invoice|checkout|order\/pay)\b[^\s)]*/gi,
  },
  {
    type: 'token',
    placeholder: '[API_KEY]',
    minLevel: 'low',
    regex: /\bsk-[A-Za-z0-9_-]{16,}\b/g,
  },
  {
    type: 'token',
    placeholder: '[API_KEY]',
    minLevel: 'low',
    regex: /\b(?:gh[pousr]|github_pat)_[A-Za-z0-9_]{20,}\b/g,
  },
  {
    type: 'token',
    placeholder: '[API_KEY]',
    minLevel: 'low',
    regex: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  },
  {
    type: 'token',
    placeholder: '[API_KEY]',
    minLevel: 'low',
    regex: /\bAIza[A-Za-z0-9_-]{20,}\b/g,
  },
  {
    type: 'token',
    placeholder: '[API_KEY]',
    minLevel: 'low',
    regex: /\bAKIA[A-Z0-9]{16}\b/g,
  },
  {
    type: 'token',
    placeholder: 'Bearer [API_KEY]',
    minLevel: 'low',
    regex: /\bBearer\s+[A-Za-z0-9._-]{16,}\b/gi,
  },
  {
    type: 'secret',
    placeholder: '[SECRET]',
    minLevel: 'low',
    regex: /^[ \t]*(?:export[ \t]+)?([A-Z][A-Z0-9_]{2,})\s*=\s*(.+)$/gm,
    accept: (_m, key) => SECRET_ENV_KEY.test(key),
    build: (_m, key) => `${key}=[SECRET]`,
  },
  {
    // Long high-entropy base64-like blobs (gated to high to avoid false positives).
    type: 'secret',
    placeholder: '[SECRET]',
    minLevel: 'high',
    regex: /\b[A-Za-z0-9+/]{44,}={0,2}\b/g,
    accept: (m) => /\d/.test(m) && /[A-Za-z]/.test(m),
  },
  {
    type: 'password',
    placeholder: '[PASSWORD]',
    minLevel: 'low',
    regex:
      /(парол[ьяи]|password|пасс|pwd|pin[- ]?код|otp|код\s+(?:из\s+смс|подтверждени[ея]))\s*[:=–-]?\s*([^\s,.;]{3,})/gi,
    build: (_m, label) => `${label}: [PASSWORD]`,
  },
  {
    type: 'card',
    placeholder: '[CARD]',
    minLevel: 'medium',
    regex: /\b(?:\d[ -]?){13,19}\b/g,
    accept: (m) => luhnValid(m),
  },
  {
    type: 'phone',
    placeholder: '[PHONE]',
    minLevel: 'medium',
    regex: /(?<!\d)(?:\+?\d[\d ()-]{8,}\d)(?!\d)/g,
    accept: (m) => {
      const digits = m.replace(/\D/g, '').length;
      return digits >= 10 && digits <= 15;
    },
  },
  {
    type: 'email',
    placeholder: '[EMAIL]',
    minLevel: 'medium',
    regex: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
  },
  {
    type: 'address',
    placeholder: '[ADDRESS]',
    minLevel: 'high',
    regex:
      /(?:ул\.|улица|просп\.|проспект|пр-т|пер\.|переулок|ш\.|шоссе|наб\.|набережная|бул\.|бульвар|б-р)\s+[^\n,.;]{2,40}(?:,?\s*(?:д\.?|дом)\s*\d+[а-яА-Я]?)?(?:,?\s*(?:кв\.?|квартира)\s*\d+)?/gi,
  },
  {
    type: 'personal',
    placeholder: '[PERSONAL]',
    minLevel: 'high',
    // Russian passport (4+6 digits) and SNILS.
    regex: /\b(?:\d{4}\s?\d{6}|\d{3}-\d{3}-\d{3}\s?\d{2})\b/g,
  },
];

/**
 * Redact secrets and personal data from free text. Higher levels redact more
 * aggressively. Returns the cleaned text plus a list of (hashed) findings.
 */
export function redactText(input: string, level: RedactLevel = 'medium'): RedactionResult {
  if (!input) return { text: '', findings: [] };

  const findings: RedactionFinding[] = [];
  let text = input;

  for (const rule of RULES) {
    if (LEVEL_RANK[level] < LEVEL_RANK[rule.minLevel]) continue;
    text = text.replace(rule.regex, (match: string, ...rest: unknown[]) => {
      const groups = rest.filter((value): value is string => typeof value === 'string');
      if (rule.accept && !rule.accept(match, ...groups)) return match;
      findings.push({
        type: rule.type,
        placeholder: rule.placeholder,
        valueHash: hashValue(match),
      });
      return rule.build ? rule.build(match, ...groups) : rule.placeholder;
    });
  }

  return { text, findings };
}

export function isSevereFinding(type: RedactionFindingType): boolean {
  return SEVERE_TYPES.has(type);
}

export function severeFindingsCount(findings: RedactionFinding[]): number {
  return findings.filter((finding) => isSevereFinding(finding.type)).length;
}
