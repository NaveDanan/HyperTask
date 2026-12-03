import { inflateRawSync } from 'node:zlib';

const ZIP_TOTAL = 48 * 1024 * 1024;
const ZIP_ENTRY = 16 * 1024 * 1024;
const officeRoots = { docx: 'word/document.xml', xlsx: 'xl/workbook.xml', pptx: 'ppt/presentation.xml' } as const;
const officeTypes = {
  docx: 'wordprocessingml.document.main',
  xlsx: 'spreadsheetml.sheet.main',
  pptx: 'presentationml.presentation.main',
} as const;

export function hyperBotOfficeZip(data: Buffer): keyof typeof officeRoots {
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
  let total = 0;
  let contentTypes = '';
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > end || data.readUInt32LE(cursor) !== 0x02014b50) throw invalid();
    const flags = data.readUInt16LE(cursor + 8);
    const method = data.readUInt16LE(cursor + 10);
    const compressed = data.readUInt32LE(cursor + 20);
    const size = data.readUInt32LE(cursor + 24);
    const nameLength = data.readUInt16LE(cursor + 28);
    const start = data.readUInt32LE(cursor + 42);
    const nameBytes = data.subarray(cursor + 46, cursor + 46 + nameLength);
    const name = nameBytes.toString('utf8').toLowerCase();
    total += size;
    cursor += 46 + nameLength + data.readUInt16LE(cursor + 30) + data.readUInt16LE(cursor + 32);
    if (cursor > end || !name || name.startsWith('/') || /[\\:\0]/.test(name) ||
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
    if (unpacked.length !== size) throw invalid();
    if (name.endsWith('.xml') || name.endsWith('.rels')) {
      // The Office formats use XML. Reject DTDs/entities before handing the package to any parser.
      const xml = unpacked.toString('utf8');
      if (xml.includes('\0') || /<!\s*(?:DOCTYPE|ENTITY)\b/i.test(xml)) throw invalid();
      if (name === '[content_types].xml') contentTypes = xml;
    }
  }
  ranges.sort((a, b) => a.start - b.start);
  if (cursor !== end || ranges.some((range, i) => i > 0 && range.start < ranges[i - 1]!.end)) throw invalid();
  const formats = (Object.keys(officeRoots) as (keyof typeof officeRoots)[]).filter(type =>
    entries.has(officeRoots[type]) && contentTypes.includes('application/vnd.openxmlformats-officedocument.' + officeTypes[type] + '+xml'));
  if (formats.length !== 1 || /macroenabled|vbaproject/i.test(contentTypes)) throw invalid();
  return formats[0]!;
}
