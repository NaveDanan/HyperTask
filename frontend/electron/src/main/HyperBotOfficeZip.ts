import { crc32, inflateRawSync } from 'node:zlib';

const ZIP_TOTAL = 48 * 1024 * 1024;
const ZIP_ENTRY = 16 * 1024 * 1024;
const officeRoots = { docx: 'word/document.xml', xlsx: 'xl/workbook.xml', pptx: 'ppt/presentation.xml' } as const;
const officeTypes = {
  docx: 'wordprocessingml.document.main',
  xlsx: 'spreadsheetml.sheet.main',
  pptx: 'presentationml.presentation.main',
} as const;

type Office = keyof typeof officeRoots;
type Entry = { name: Buffer; raw: Buffer; size: number; method: number; crc: number };

function safeXmlMarkup(xml: string, invalid: () => Error) {
  if (xml.includes('\0')) throw invalid();
  const marker = /<!--|<!\[CDATA\[|<!\s*(?:DOCTYPE|ENTITY)\b/gi;
  const markup: string[] = [];
  let start = 0;
  for (let match = marker.exec(xml); match; match = marker.exec(xml)) {
    const terminator = match[0] === '<!--' ? '-->' : match[0] === '<![CDATA[' ? ']]>' : undefined;
    const end = terminator ? xml.indexOf(terminator, marker.lastIndex) : -1;
    if (end < 0) throw invalid();
    markup.push(xml.slice(start, match.index));
    start = marker.lastIndex = end + 3;
  }
  return start ? markup.join('') + xml.slice(start) : xml;
}

function validated(data: Buffer) {
  const invalid = () => new Error('This Office archive is damaged, uses an unsupported format, or exceeds the unpacked size limit.');
  let end = data.length - 22;
  const first = Math.max(0, end - 65535);
  while (end >= first && (data.readUInt32LE(end) !== 0x06054b50 || end + 22 + data.readUInt16LE(end + 20) !== data.length)) end--;
  if (end < first) throw invalid();
  const count = data.readUInt16LE(end + 10);
  let cursor = data.readUInt32LE(end + 16);
  const central = cursor;
  if (data.readUInt32LE(end + 4) !== 0 || data.readUInt16LE(end + 8) !== count || !count ||
      count > 2048 || cursor + data.readUInt32LE(end + 12) !== end) throw invalid();

  const entries = new Set<string>();
  const ranges: { start: number; end: number }[] = [];
  const packageEntries: Entry[] = [];
  const utf8 = new TextDecoder('utf-8', { fatal: true });
  let total = 0;
  let contentTypes = '';
  let xmlTags = 0, cells = 0;
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > end || data.readUInt32LE(cursor) !== 0x02014b50) throw invalid();
    const flags = data.readUInt16LE(cursor + 8);
    const method = data.readUInt16LE(cursor + 10);
    const crc = data.readUInt32LE(cursor + 16);
    const compressed = data.readUInt32LE(cursor + 20);
    const size = data.readUInt32LE(cursor + 24);
    const nameLength = data.readUInt16LE(cursor + 28);
    const start = data.readUInt32LE(cursor + 42);
    const nameBytes = data.subarray(cursor + 46, cursor + 46 + nameLength);
    let originalName: string;
    try { originalName = utf8.decode(nameBytes); } catch { throw invalid(); }
    const name = originalName.toLowerCase();
    total += size;
    cursor += 46 + nameLength + data.readUInt16LE(cursor + 30) + data.readUInt16LE(cursor + 32);
    if (cursor > end || !name || name.length > 512 || name.startsWith('/') || /[\\:\0]/.test(name) ||
        name.split('/').some(part => part === '.' || part === '..') || entries.has(name) ||
        size > ZIP_ENTRY || total > ZIP_TOTAL || flags & 1 || (method !== 0 && method !== 8) ||
        start + 30 > central || data.readUInt32LE(start) !== 0x04034b50) throw invalid();
    entries.add(name);

    const localNameLength = data.readUInt16LE(start + 26);
    const offset = start + 30 + localNameLength + data.readUInt16LE(start + 28);
    if (offset + compressed > central || localNameLength !== nameLength ||
        !data.subarray(start + 30, start + 30 + localNameLength).equals(nameBytes) ||
        data.readUInt16LE(start + 8) !== method || data.readUInt16LE(start + 6) !== flags ||
        (!(flags & 8) && (data.readUInt32LE(start + 18) !== compressed || data.readUInt32LE(start + 22) !== size))) throw invalid();
    ranges.push({ start, end: offset + compressed });
    const raw = data.subarray(offset, offset + compressed);
    let unpacked: Buffer;
    try { unpacked = method === 0 ? raw : inflateRawSync(raw, { maxOutputLength: Math.max(1, size) }); } catch { throw invalid(); }
    if (unpacked.length !== size || crc32(unpacked) !== crc) throw invalid();
    if (name.endsWith('.xml') || name.endsWith('.rels')) {
      // The Office formats use XML. Reject DTDs/entities before handing the package to any parser.
      let xml: string;
      try { xml = utf8.decode(unpacked); } catch { throw invalid(); }
      const markup = safeXmlMarkup(xml, invalid);
      for (const match of markup.matchAll(/<([_a-zA-Z][\w.:-]*)(?=\s|\/?>)/g)) {
        if (++xmlTags > 600_000) throw invalid();
        if (name.startsWith('xl/worksheets/') && match[1]!.split(':').at(-1) === 'c' && ++cells > 100_000) throw invalid();
      }
      if (name === '[content_types].xml') contentTypes = markup;
    }
    packageEntries.push({ name: Buffer.from(originalName), raw, size, method, crc });
  }
  ranges.sort((a, b) => a.start - b.start);
  if (cursor !== end || ranges.some((range, i) => i > 0 && range.start < ranges[i - 1]!.end)) throw invalid();
  const formats = (Object.keys(officeRoots) as (keyof typeof officeRoots)[]).filter(type =>
    entries.has(officeRoots[type]) && contentTypes.includes('application/vnd.openxmlformats-officedocument.' + officeTypes[type] + '+xml'));
  if (formats.length !== 1 || /macroenabled|vbaproject/i.test(contentTypes)) throw invalid();
  return { type: formats[0]!, entries: packageEntries };
}

export function hyperBotOfficeZip(data: Buffer): Office { return validated(data).type; }

/** Emit one fresh directory using only verified records, with no original extra fields, comments or offsets. */
export function hyperBotCanonicalOfficeZip(data: Buffer, expected: Office): Buffer {
  const { entries, type } = validated(data);
  if (type !== expected) throw new Error('The file contents do not match its format.');
  const local: Buffer[] = [], central: Buffer[] = [];
  let offset = 0, centralSize = 0;
  for (const entry of entries) {
    const head = Buffer.alloc(30), dir = Buffer.alloc(46);
    head.writeUInt32LE(0x04034b50); dir.writeUInt32LE(0x02014b50);
    dir.writeUInt16LE(20, 4);
    head.writeUInt16LE(20, 4); head.writeUInt16LE(0x0800, 6); head.writeUInt16LE(entry.method, 8);
    head.writeUInt32LE(entry.crc, 14); head.writeUInt32LE(entry.raw.length, 18); head.writeUInt32LE(entry.size, 22);
    head.writeUInt16LE(entry.name.length, 26);
    head.copy(dir, 6, 4, 28);
    dir.writeUInt32LE(offset, 42);
    if (entry.name.at(-1) === 47) dir.writeUInt32LE(0x10, 38);
    local.push(head, entry.name, entry.raw);
    central.push(dir, entry.name);
    offset += head.length + entry.name.length + entry.raw.length;
    centralSize += dir.length + entry.name.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, ...central, end]);
}
