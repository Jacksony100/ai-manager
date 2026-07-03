import unzipper from 'unzipper';

/**
 * DOCX → plain text extraction for the filled brief (spec §1.5). A .docx is a
 * ZIP whose `word/document.xml` holds the WordprocessingML body. We already ship
 * `unzipper` (used by the memory-export import), so no new dependency is added —
 * paragraphs (`</w:p>`), line breaks (`<w:br/>`) and tabs (`<w:tab/>`) are turned
 * into text, tags stripped, XML entities decoded. Deterministic and pure.
 */

export type BriefParseErrorCode = 'not_a_docx' | 'empty_document' | 'unsupported_format';

export class BriefParseError extends Error {
  constructor(
    readonly code: BriefParseErrorCode,
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'BriefParseError';
  }
}

/** Known "this is a Word .docx" signals. */
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

export function isDocxFileName(fileName: string | null | undefined): boolean {
  return Boolean(fileName && /\.docx$/i.test(fileName.trim()));
}

export function isDocxMime(mime: string | null | undefined): boolean {
  return Boolean(mime && mime.toLowerCase().includes('wordprocessingml.document'));
}

/** Does this look like a brief file at all (docx, or a name/text fallback)? */
export function looksLikeBrief(fileName: string | null | undefined): boolean {
  return isDocxFileName(fileName) || /бриф|brief/i.test(fileName ?? '');
}

function decodeEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, code: string) => String.fromCodePoint(parseInt(code, 16)));
}

/**
 * Turn the raw `word/document.xml` markup into readable text: paragraph/line/tab
 * boundaries first, then strip the remaining tags and decode entities.
 */
export function documentXmlToText(xml: string): string {
  const withBreaks = xml
    .replace(/<w:tab\b[^>]*\/?>/g, '\t')
    .replace(/<w:br\b[^>]*\/?>/g, '\n')
    .replace(/<\/w:p>/g, '\n')
    .replace(/<\/w:tr>/g, '\n')
    .replace(/<\/w:tc>/g, '\t');
  const stripped = withBreaks.replace(/<[^>]+>/g, '');
  return decodeEntities(stripped)
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/\t{2,}/g, '\t')
    .trim();
}

/**
 * Extract the plain text of a .docx buffer. Throws BriefParseError('not_a_docx')
 * when the buffer is not a valid zip or has no `word/document.xml`. Never returns
 * a partially-decoded blob of XML.
 */
export async function extractDocxText(buffer: Buffer): Promise<string> {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new BriefParseError('not_a_docx', 'empty buffer');
  }
  // ZIP local-file-header magic "PK\x03\x04" — fail fast on a non-zip payload
  // instead of letting unzipper throw an opaque error.
  if (!(buffer[0] === 0x50 && buffer[1] === 0x4b)) {
    throw new BriefParseError('not_a_docx', 'missing zip signature');
  }

  let directory: unzipper.CentralDirectory;
  try {
    directory = await unzipper.Open.buffer(buffer);
  } catch (error) {
    throw new BriefParseError(
      'not_a_docx',
      `unreadable zip: ${error instanceof Error ? error.message : 'unknown'}`,
    );
  }

  const entry = directory.files.find((file) => file.path === 'word/document.xml');
  if (!entry) throw new BriefParseError('not_a_docx', 'no word/document.xml');

  const xml = (await entry.buffer()).toString('utf8');
  return documentXmlToText(xml);
}

export interface DocxParseInput {
  buffer: Buffer;
  fileName?: string | null;
  mime?: string | null;
}

export interface DocxParseResult {
  text: string;
  isEmpty: boolean;
  charCount: number;
}

/**
 * Validate the incoming file is a supported brief document and extract its text.
 * DOCX is the primary format; a plain-text buffer (fallback the client pasted or
 * a .txt they attached) is accepted too. Anything else raises
 * BriefParseError('unsupported_format').
 */
export async function parseBriefDocument(input: DocxParseInput): Promise<DocxParseResult> {
  const looksDocx =
    isDocxFileName(input.fileName) ||
    isDocxMime(input.mime) ||
    (Buffer.isBuffer(input.buffer) && input.buffer[0] === 0x50 && input.buffer[1] === 0x4b);

  let text: string;
  if (looksDocx) {
    text = await extractDocxText(input.buffer);
  } else if (isPlainTextLike(input)) {
    text = input.buffer.toString('utf8').trim();
  } else {
    throw new BriefParseError('unsupported_format', input.mime ?? input.fileName ?? 'unknown');
  }

  // Normalize non-breaking spaces (common in Word docs) to plain spaces.
  const normalized = text.replace(/ /g, ' ').trim();
  const meaningful = normalized.replace(/\s+/g, '');
  return {
    text: normalized,
    isEmpty: meaningful.length < 40,
    charCount: normalized.length,
  };
}

function isPlainTextLike(input: DocxParseInput): boolean {
  if (input.mime && /^text\//i.test(input.mime)) return true;
  if (input.fileName && /\.(txt|md)$/i.test(input.fileName)) return true;
  return false;
}

export const BRIEF_DOCX_MIME = DOCX_MIME;
