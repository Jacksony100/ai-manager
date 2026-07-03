/**
 * Minimal STORE-method (uncompressed) ZIP writer that produces a valid .docx
 * buffer for tests. `unzipper` reads stored entries fine, so this lets brief
 * fixtures be generated in-memory without committing binaries or adding a zip
 * dependency. Only what the brief parser needs is emitted: [Content_Types].xml
 * and word/document.xml.
 */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

interface ZipEntry {
  name: string;
  data: Buffer;
}

function localHeader(entry: ZipEntry, crc: number): Buffer {
  const name = Buffer.from(entry.name, 'utf8');
  const h = Buffer.alloc(30);
  h.writeUInt32LE(0x04034b50, 0);
  h.writeUInt16LE(20, 4);
  h.writeUInt16LE(0, 6);
  h.writeUInt16LE(0, 8); // method 0 = store
  h.writeUInt16LE(0, 10);
  h.writeUInt16LE(0, 12);
  h.writeUInt32LE(crc, 14);
  h.writeUInt32LE(entry.data.length, 18);
  h.writeUInt32LE(entry.data.length, 22);
  h.writeUInt16LE(name.length, 26);
  h.writeUInt16LE(0, 28);
  return Buffer.concat([h, name]);
}

function centralHeader(entry: ZipEntry, crc: number, offset: number): Buffer {
  const name = Buffer.from(entry.name, 'utf8');
  const h = Buffer.alloc(46);
  h.writeUInt32LE(0x02014b50, 0);
  h.writeUInt16LE(20, 4);
  h.writeUInt16LE(20, 6);
  h.writeUInt16LE(0, 8);
  h.writeUInt16LE(0, 10);
  h.writeUInt16LE(0, 12);
  h.writeUInt16LE(0, 14);
  h.writeUInt32LE(crc, 16);
  h.writeUInt32LE(entry.data.length, 20);
  h.writeUInt32LE(entry.data.length, 24);
  h.writeUInt16LE(name.length, 28);
  h.writeUInt16LE(0, 30);
  h.writeUInt16LE(0, 32);
  h.writeUInt16LE(0, 34);
  h.writeUInt16LE(0, 36);
  h.writeUInt32LE(0, 38);
  h.writeUInt32LE(offset, 42);
  return Buffer.concat([h, name]);
}

export function buildZip(entries: ZipEntry[]): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const crc = crc32(entry.data);
    const lh = localHeader(entry, crc);
    parts.push(lh, entry.data);
    central.push(centralHeader(entry, crc, offset));
    offset += lh.length + entry.data.length;
  }
  const cd = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...parts, cd, eocd]);
}

function escapeXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Build a valid .docx buffer whose body is the given paragraphs (one <w:p> each). */
export function makeDocx(paragraphs: string[]): Buffer {
  const body = paragraphs
    .map((p) => `<w:p><w:r><w:t xml:space="preserve">${escapeXml(p)}</w:t></w:r></w:p>`)
    .join('');
  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`;
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`;
  return buildZip([
    { name: '[Content_Types].xml', data: Buffer.from(contentTypes, 'utf8') },
    { name: 'word/document.xml', data: Buffer.from(documentXml, 'utf8') },
  ]);
}

/** A realistic filled-brief document (numbered questions with client answers). */
export const FILLED_BRIEF_PARAGRAPHS: string[] = [
  'БРИФ НА РАЗРАБОТКУ ПРОЕКТА',
  '1. Контактная информация',
  '1.1. Как к вам обращаться?',
  'Иван Петров, директор',
  '1.2. Какой удобный способ связи?',
  'Telegram и телефон',
  '3. Цель проекта',
  '3.1. Что нужно разработать?',
  'Интернет-магазин одежды под ключ',
  '3.2. Какая главная цель проекта?',
  'Продавать одежду онлайн и принимать заявки',
  '7. Функционал',
  '7.1. Какой функционал обязательно нужен?',
  'каталог, корзина, оплата, личный кабинет',
  '7.5. Нужны ли оплаты?',
  'онлайн-оплата, ЮKassa',
  '12. Сроки и бюджет',
  '12.1. Когда нужно запустить проект?',
  'к 1 сентября',
  '12.3. Какой ориентировочный бюджет?',
  'до 300 000 рублей',
  'Итоговый короткий вопрос',
  'Опишите проект в 5-10 предложениях.',
  'Мы небольшой бренд одежды, нужен интернет-магазин с оплатой и админкой, запуск к 1 сентября, бюджет до 300 тысяч.',
];

export const FILLED_BRIEF_TEXT = FILLED_BRIEF_PARAGRAPHS.join('\n');
