import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { createRequire, findPackageJSON } from 'node:module';
import { afterEach, expect, it, vi } from 'vitest';
import { Document, HeadingLevel, Packer, Paragraph } from 'docx';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import PptxGenJS from 'pptxgenjs';
import { HYPER_BOT_FILE_BYTES, HyperBotFileName } from '@shared/HyperBotFiles';
import { HYPER_BOT_FILE_TOOLS } from '@shared/HyperBots';
import { HYPER_BOT_NOTE_LENGTH } from '@shared/HyperBotNotes';
import { hyperBotExtractDocument, hyperBotIdentifyDocument, hyperBotValidateDocument } from './HyperBotDocuments';
import { HyperBotCreateFile, hyperBotGenerateFile } from './HyperBotGenerateFiles';
import { hyperBotFileTools } from './HyperBotFileTools';
import { hyperBotReplyArtifacts } from './HyperBotArtifacts';
import { HyperBotNotes } from './HyperBotNotes';
import { hyperBotApplyReflection, hyperBotEmptyProfile } from './HyperBotPersonalization';
import { HyperBotVault } from './HyperBotVault';
import { HyperBotWorkspace } from './HyperBotWorkspace';
import { hyperBotHoldWindowsDirectory } from './HyperBotWindowsFiles';
import { HyperBotsTools } from './HyperBotsConnectors';
import { HyperBotsOpenAIEngine, type HyperBotsEngine } from './HyperBotsEngine';
import { HyperBotsRuntime } from './HyperBotsRuntime';
import { HyperBotsStore } from './HyperBotsStore';

const dirs: string[] = [];
const signal = new AbortController().signal;
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l2sAAAAASUVORK5CYII=', 'base64');
const reply = (content: string) => ({ message: { role: 'assistant' as const, content }, finishReason: 'stop' });
const bytes = (text: string) => new TextEncoder().encode(text);
const fixtureRoot = () => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'hypertask-bot-files-test-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  vi.useRealTimers();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function pdfFile() {
  const stream = 'BT /F1 14 Tf 50 700 Td (HyperTask sample PDF) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length ' + Buffer.byteLength(stream) + ' >>\nstream\n' + stream + '\nendstream',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const start = Buffer.byteLength(pdf);
    pdf += (index + 1) + ' 0 obj\n' + object + '\nendobj\n';
    return start;
  });
  const xref = Buffer.byteLength(pdf);
  pdf += 'xref\n0 6\n0000000000 65535 f \n' + offsets.map(offset => String(offset).padStart(10, '0') + ' 00000 n \n').join('') +
    'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n';
  return Buffer.from(pdf);
}

it('encrypts the per-account vault, returns metadata only, and keeps newer clipboard content', async () => {
  vi.useFakeTimers();
  const root = fixtureRoot();
  const key = randomBytes(32);
  const cipher = {
    isEncryptionAvailable: () => true,
    encryptString(value: string) {
      const iv = randomBytes(16);
      const encrypt = createCipheriv('aes-256-ctr', key, iv);
      return Buffer.concat([iv, encrypt.update(value), encrypt.final()]);
    },
    decryptString(value: Buffer) {
      const decrypt = createDecipheriv('aes-256-ctr', key, value.subarray(0, 16));
      return Buffer.concat([decrypt.update(value.subarray(16)), decrypt.final()]).toString('utf8');
    },
  };
  let text = '';
  const clipboard = { writeText: async (value: string) => { text = value; }, readText: async () => text, clear: async () => { text = ''; } };
  const secret = 'fixture-password-only';
  const vault = new HyperBotVault(root, cipher, clipboard);
  vault.add({ label: 'Work account', username: 'owner', password: secret });
  expect(fs.readFileSync(path.join(root, 'vault.enc')).includes(Buffer.from(secret))).toBe(false);
  const reloaded = new HyperBotVault(root, cipher, clipboard);
  const rows = reloaded.list();
  expect(rows).toEqual([{ id: expect.any(String), label: 'Work account', username: 'owner', kind: 'login', botsMayUse: false, createdBy: 'user', createdAt: expect.any(String) }]);
  await reloaded.copy(rows[0]!.id);
  expect(text).toBe(secret);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(text).toBe('');
  await reloaded.copy(rows[0]!.id);
  await clipboard.writeText('new clipboard text');
  await vi.advanceTimersByTimeAsync(31_000);
  expect(text).toBe('new clipboard text');
  reloaded.remove(rows[0]!.id);
  expect(reloaded.list()).toEqual([]);
  expect(new HyperBotVault(fixtureRoot(), cipher, clipboard).list()).toEqual([]);
});

it('refuses to open a vault when OS encryption is unavailable', () => {
  const root = fixtureRoot();
  const encryptString = vi.fn();
  const cipher = { isEncryptionAvailable: () => false, encryptString, decryptString: vi.fn() };
  const vault = new HyperBotVault(root, cipher, { readText: () => '', writeText: vi.fn(), clear: vi.fn() });
  expect(() => vault.list()).toThrow('OS encryption is unavailable');
  expect(() => vault.add({ label: 'Test', username: '', password: 'fixture' })).toThrow('OS encryption is unavailable');
  expect(encryptString).not.toHaveBeenCalled();
  expect(fs.existsSync(path.join(root, 'vault.enc'))).toBe(false);
});

it('keeps Hebrew names and duplicate suffixes inside one bot and rejects paths, links and oversized writes', () => {
  const workspace = new HyperBotWorkspace(fixtureRoot());
  const first = workspace.create('scout', 'דוח.txt', Buffer.from('one'), 'text');
  const second = workspace.create('scout', 'דוח.txt', Buffer.from('two'), 'text');
  expect(second.name).toBe('דוח (2).txt');
  expect(workspace.readFile(first).toString()).toBe('one');
  expect(workspace.readFile(second).toString()).toBe('two');
  expect(workspace.list('scribe')).toEqual([]);
  for (const name of ['../state.json', 'x\\file.txt', 'x.txt:payload', 'CON.txt', 'COM¹.txt', 'a.', 'a\u202eb.txt']) {
    expect(HyperBotFileName.safeParse(name).success).toBe(false);
    expect(() => workspace.readFile({ botId: 'scout', name })).toThrow();
  }
  expect(() => workspace.list('../scout')).toThrow();
  const outside = fixtureRoot();
  fs.writeFileSync(path.join(outside, 'outside.txt'), 'outside');
  const botFolder = workspace.ensureFolder('scribe');
  fs.rmdirSync(path.join(botFolder, 'files'));
  fs.symlinkSync(outside, path.join(botFolder, 'files'), process.platform === 'win32' ? 'junction' : 'dir');
  expect(() => workspace.list('scribe')).toThrow(/unsafe path/);
  expect(() => workspace.readFile({ botId: 'scribe', name: 'outside.txt' })).toThrow(/unsafe path/);
  expect(() => workspace.delete('scribe', 'outside.txt')).toThrow(/unsafe path/);
  expect(fs.readFileSync(path.join(outside, 'outside.txt'), 'utf8')).toBe('outside');

  const hardlink = workspace.filePath('scout', 'link.txt');
  fs.linkSync(path.join(outside, 'outside.txt'), hardlink);
  expect(workspace.list('scout').map(file => file.name)).not.toContain('link.txt');
  expect(() => workspace.readFile({ botId: 'scout', name: 'link.txt' })).toThrow(/unsafe path/);
  expect(() => workspace.prepare([{ name: 'huge.txt', data: new Uint8Array(HYPER_BOT_FILE_BYTES + 1) }])).toThrow('16 MB');
  workspace.delete('scout', first.name);
  workspace.create('scout', first.name, Buffer.from('replacement'), 'text');
  expect(() => workspace.readFile(first)).toThrow('removed or changed');
});

it('enforces total bot folder bytes and rolls back a partially completed multi-bot save', () => {
  const workspace = new HyperBotWorkspace(fixtureRoot());
  workspace.ensureFolder('scribe');
  const file = fs.openSync(workspace.filePath('scribe', 'external.txt'), 'wx');
  try { fs.ftruncateSync(file, 128 * 1024 * 1024); } finally { fs.closeSync(file); }
  const prepared = workspace.prepare([{ name: 'short.txt', data: bytes('one') }]);
  expect(() => workspace.save(['scout', 'scribe'], prepared)).toThrow('128 MB');
  expect(workspace.list('scout')).toEqual([]);
  expect(workspace.list('scribe')).toHaveLength(1);
});

it.skipIf(process.platform !== 'win32')('holds bot folder ancestors against replacement while a Windows operation runs', () => {
  const root = fixtureRoot();
  const parent = fs.mkdirSync(path.join(root, 'parent')) ?? path.join(root, 'parent');
  const child = path.join(parent, 'child');
  fs.mkdirSync(child);
  const release = hyperBotHoldWindowsDirectory(child);
  try { expect(() => fs.renameSync(parent, parent + '-replaced')).toThrow(); }
  finally { release(); }
  fs.renameSync(parent, parent + '-replaced');
});

const patch = (...lines: string[]) => ['*** Begin Patch', ...lines, '*** End Patch'].join('\n');

it('adds, edits, moves and deletes text files with lenient anchors, original context and end-of-file matching', () => {
  const workspace = new HyperBotWorkspace(fixtureRoot());
  workspace.create('scout', 'דוח.md', Buffer.from('\ufeff  ## Heading — draft\r\n  keep this \nrepeat\r\nother\r\nrepeat'), 'text');
  workspace.create('scout', 'discard.txt', Buffer.from('discard me'), 'text');
  const result = workspace.applyPatch('scout', patch(
    '*** Update File: ./files/דוח.md', '*** Move to: סיכום.md', '@@ ## Heading - draft', ' keep this', '-repeat', '+first',
    '@@', '-repeat', '+last', '*** End of File', '*** Delete File: discard.txt', '*** Add File: file.json', '+{"done":true}',
  ));
  expect(result.changes).toEqual([
    { action: 'moved', name: 'סיכום.md', from: 'דוח.md' }, { action: 'deleted', name: 'discard.txt' }, { action: 'added', name: 'file.json' },
  ]);
  expect(workspace.readFile({ botId: 'scout', name: 'סיכום.md' }).toString()).toBe('\ufeff  ## Heading — draft\r\n  keep this \nfirst\r\nother\r\nlast\r\n');
  expect(workspace.readFile({ botId: 'scout', name: 'file.json' }).toString()).toBe('{"done":true}\n');
  expect(workspace.list('scout').map(file => file.name)).toHaveLength(2);
});

it('preflights every patch and rolls back earlier writes on a destination collision', () => {
  const workspace = new HyperBotWorkspace(fixtureRoot());
  const original = workspace.create('scout', 'draft.md', Buffer.from('original'), 'text');
  const outside = path.join(fixtureRoot(), 'outside.txt');
  fs.writeFileSync(outside, 'outside');
  fs.linkSync(outside, workspace.filePath('scout', 'linked.txt'));
  for (const later of [
    ['*** Delete File: ../MEMORY.md'], ['*** Delete File: linked.txt'], ['*** Add File: DRAFT.md', '+collision'],
    ['*** Add File: bad.json', '+invalid json'], ['*** Update File: draft.md', '@@', '-missing', '+x'],
    ['*** Add File: linked.txt', '+attempted replacement'],
  ]) {
    expect(() => workspace.applyPatch('scout', patch('*** Add File: early.txt', '+should roll back', ...later))).toThrow();
    expect(workspace.list('scout')).toEqual([{ name: original.name, size: original.size }]);
  }
  expect(workspace.readFile(original).toString()).toBe('original');
  expect(fs.readFileSync(outside, 'utf8')).toBe('outside');
});

it('trims distinct old and new trailing blank rows when patch context has no blank line', () => {
  const workspace = new HyperBotWorkspace(fixtureRoot());
  workspace.create('scout', 'draft.md', Buffer.from('before\n'), 'text');
  workspace.applyPatch('scout', patch('*** Update File: draft.md', '@@', '-before', '-', '+after', '+', '*** End of File'));
  expect(workspace.readFile({ botId: 'scout', name: 'draft.md' }).toString()).toBe('after\n');
});

it('parses quoted and unquoted artifact directives and keeps Markdown examples and unsafe paths literal', () => {
  const workspace = new HyperBotWorkspace(fixtureRoot());
  workspace.create('scout', 'דוח Q3.txt', Buffer.from('scout'), 'text');
  workspace.create('scout', 'readme.md', Buffer.from('readme'), 'text');
  workspace.create('scribe', 'private.txt', Buffer.from('scribe'), 'text');
  const unchanged = [
    "`:artifact{path='readme.md'}`", "\\:artifact{path='readme.md'}", '```md', ":artifact{path='readme.md'}", '```',
    ":artifact{path='../scribe/files/private.txt'}", ':artifact{path=private.txt}', ':artifact{path=readme.md path=readme.md}',
  ].join('\n');
  const parsed = hyperBotReplyArtifacts(
    "See :artifact{path='files/דוח Q3.txt' label='team\\'s report' sheet='Revenue' range=A1:D8} and :artifact{path=readme.md}.\n" + unchanged,
    name => workspace.reference('scout', name),
  );
  expect(parsed.text).toBe("See team's report and readme.md.\n" + unchanged);
  expect(hyperBotReplyArtifacts(':artifact{path=readme.md}\nDone', name => workspace.reference('scout', name)).text).toBe('\nDone');
  expect(parsed.artifacts).toMatchObject([
    { botId: 'scout', name: 'דוח Q3.txt', label: "team's report", sheet: 'Revenue', range: 'A1:D8' }, { name: 'readme.md' },
  ]);
});

it('keeps a recreated bot separate from the previous bot with the same ID', () => {
  const root = fixtureRoot();
  const workspace = new HyperBotWorkspace(root);
  const store = new HyperBotsStore(path.join(root, 'state.json'));
  const runtime = new HyperBotsRuntime({
    store, workspace, engine: { complete: vi.fn() }, tools: new HyperBotsTools(hyperBotFileTools(workspace)), defaultModel: async () => 'model',
  });
  const settings = runtime.settings();
  const original = workspace.create('scout', 'old.txt', Buffer.from('previous files'), 'text');
  runtime.saveSettings({
    ...settings,
    bots: settings.bots.filter(bot => bot.id !== 'scout'),
    rooms: settings.rooms.filter(room => room.kind !== 'direct' || !room.botIds.includes('scout'))
      .map(room => ({ ...room, botIds: room.botIds.filter(id => id !== 'scout') })),
  });
  runtime.saveSettings(settings);
  expect(workspace.list('scout')).toEqual([]);
  expect(() => workspace.readFile(original)).toThrow('removed or changed');
  const archive = path.join(root, 'bots', '.archive');
  const archived = fs.readdirSync(archive);
  expect(archived).toHaveLength(1);
  expect(fs.readFileSync(path.join(archive, archived[0]!, 'files', 'old.txt'), 'utf8')).toBe('previous files');
});

it('refuses to attach files to a bot recreated during model discovery', async () => {
  const root = fixtureRoot();
  const workspace = new HyperBotWorkspace(root);
  const store = new HyperBotsStore(null);
  let resolveModel!: (model: string) => void;
  const pendingModel = new Promise<string>(resolve => { resolveModel = resolve; });
  const defaultModel = vi.fn(() => pendingModel);
  const runtime = new HyperBotsRuntime({ store, workspace, engine: { complete: vi.fn() },
    tools: new HyperBotsTools(hyperBotFileTools(workspace)), defaultModel });
  const settings = runtime.settings();
  const post = runtime.post({ roomId: 'dm-scout', text: 'Read the attached file', clientMessageId: randomUUID(),
    uploads: [{ name: 'note.txt', data: bytes('sample') }] });
  expect(defaultModel).toHaveBeenCalledOnce();
  runtime.saveSettings({ ...settings, bots: settings.bots.filter(bot => bot.id !== 'scout'), rooms: settings.rooms
    .filter(room => room.id !== 'dm-scout').map(room => ({ ...room, botIds: room.botIds.filter(id => id !== 'scout') })) });
  runtime.saveSettings(settings);
  resolveModel('fixture');
  await expect(post).rejects.toMatchObject({ code: 'conflict' });
  expect(workspace.list('scout')).toEqual([]);
  expect(store.listRuns()).toEqual([]);
});

it('checks image and document signatures, valid UTF-8, and rejects legacy and disguised files', () => {
  expect(hyperBotIdentifyDocument('image.png', png)).toBe('image/png');
  expect(hyperBotIdentifyDocument('image.gif', Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'))).toBe('image/gif');
  const oversizedImage = Buffer.from(png);
  oversizedImage.writeUInt32BE(9000, 16);
  expect(() => hyperBotIdentifyDocument('image.png', oversizedImage)).toThrow('image limits');
  expect(hyperBotIdentifyDocument('דוח.pdf', pdfFile())).toBe('pdf');
  expect(hyperBotIdentifyDocument('notes.txt', Buffer.from('%PDF- documentation'))).toBe('text');
  expect(hyperBotIdentifyDocument('קוד.ts', Buffer.from('const value = "שלום";'))).toBe('text');
  expect(() => hyperBotIdentifyDocument('x.txt', Buffer.from([0, 1, 255]))).toThrow('contents');
  expect(() => hyperBotIdentifyDocument('x.pdf', Buffer.from('plain text'))).toThrow('contents');
  expect(() => hyperBotIdentifyDocument('x.txt', png)).toThrow('contents');
  expect(() => hyperBotIdentifyDocument('x.xls', Buffer.from('legacy'))).toThrow('Legacy');
  expect(() => hyperBotIdentifyDocument('x.xlsm', Buffer.from('macro'))).toThrow('supported');
});

it('decodes JPEG and WebP images and rejects header-only fixtures', async () => {
  const manifest = findPackageJSON('pdfjs-dist', __filename)!;
  const { createCanvas } = createRequire(manifest)('@napi-rs/canvas') as {
    createCanvas: (width: number, height: number) => { toBuffer: (type: string) => Buffer };
  };
  const canvas = createCanvas(4, 4);
  await expect(hyperBotValidateDocument('image.jpeg', canvas.toBuffer('image/jpeg'))).resolves.toBe('image/jpeg');
  await expect(hyperBotValidateDocument('image.webp', canvas.toBuffer('image/webp'))).resolves.toBe('image/webp');
  await expect(hyperBotValidateDocument('image.jpeg', Buffer.from('ffd8ffc0000b080001000101011100ffda000201ffd9', 'hex'))).rejects.toThrow('image');
  await expect(hyperBotValidateDocument('image.webp', Buffer.from('5249464612000000574542505650384c050000002f0000000000', 'hex'))).rejects.toThrow('image');
});

it('rejects oversized Office entries and false unpacked-size declarations before parsing', async () => {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types/>');
  zip.file('word/document.xml', 'A'.repeat(16 * 1024 * 1024 + 1));
  const oversized = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  expect(oversized.length).toBeLessThan(30_000);
  await expect(hyperBotValidateDocument('zip-bomb.docx', oversized)).rejects.toThrow('unpacked size');

  const lying = new JSZip();
  lying.file('entry.xml', 'A'.repeat(100_000));
  const archive = await lying.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  const end = archive.length - 22;
  const central = archive.readUInt32LE(end + 16);
  archive.writeUInt32LE(12, central + 24);
  archive.writeUInt32LE(12, 22);
  await expect(hyperBotValidateDocument('bad.docx', archive)).rejects.toThrow('unpacked size');
});

it('extracts text from a Node PDF without starting a browser worker', async () => {
  await expect(hyperBotExtractDocument(pdfFile(), 'pdf', signal)).resolves.toMatchObject({ text: expect.stringContaining('HyperTask sample PDF'), truncated: false });
});

it('extracts DOCX headings and body text from a library fixture', async () => {
  const data = await Packer.toBuffer(new Document({ sections: [{ children: [
    new Paragraph({ text: 'Decisions', heading: HeadingLevel.HEADING_1 }),
    new Paragraph({ text: 'Check the schedule', bullet: { level: 0 } }),
  ] }] }));
  await expect(hyperBotValidateDocument('meeting.docx', data)).resolves.toBe('docx');
  const result = await hyperBotExtractDocument(data, 'docx', signal);
  expect(result.text).toContain('Decisions');
  expect(result.text).toContain('Check the schedule');
});

it('rebuilds the Office directory before the parser sees an alternate end-record signature', async () => {
  const doc = await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph('Canonical document')] }] }));
  const comment = Buffer.concat([Buffer.from('PK\x05\x06'), Buffer.alloc(18), Buffer.from('x')]);
  doc.writeUInt16LE(comment.length, doc.length - 2);
  const archive = Buffer.concat([doc, comment]);
  await expect(hyperBotValidateDocument('comment.docx', archive)).resolves.toBe('docx');
  await expect(hyperBotExtractDocument(archive, 'docx', signal)).resolves.toMatchObject({ text: 'Canonical document' });
});

it('extracts XLSX sheets, CSV-like rows, and cached formula values', async () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('January');
  sheet.addRow(['Item', 'Value']);
  sheet.addRow(['North, east', { formula: '1+1', result: 2 }]);
  workbook.addWorksheet('February').addRow(['המשך']);
  const data = Buffer.from(await workbook.xlsx.writeBuffer());
  await expect(hyperBotValidateDocument('report.xlsx', data)).resolves.toBe('xlsx');
  const result = await hyperBotExtractDocument(data, 'xlsx', signal);
  expect(result.text).toContain('Sheet: January\n"Item","Value"\n"North, east","2"');
  expect(result.text).toContain('Sheet: February\n"המשך"');
});

it('accepts XML comments containing declaration-like text and rejects actual DTDs', async () => {
  const doc = await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph('Comment fixture')] }] }));
  const zip = await JSZip.loadAsync(doc);
  const word = await zip.file('word/document.xml')!.async('string');
  const prefix = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const content = word.replace(/^<\?xml[^?]*\?>/, '');
  zip.file('word/document.xml', prefix + '<!-- <!DOCTYPE sample> <!ENTITY sample "text"> -->' + content);
  await expect(hyperBotValidateDocument('comment.docx', await zip.generateAsync({ type: 'nodebuffer' }))).resolves.toBe('docx');
  zip.file('word/document.xml', prefix + '<!DOCTYPE sample>' + content);
  await expect(hyperBotValidateDocument('doctype.docx', await zip.generateAsync({ type: 'nodebuffer' }))).rejects.toThrow('Office archive');
});

it('extracts PPTX slides and notes in presentation order, including entities', async () => {
  const deck = new PptxGenJS();
  const first = deck.addSlide();
  first.addText('First < & >');
  first.addNotes('Opening notes');
  deck.addSlide().addText('Last slide');
  const data = await deck.write({ outputType: 'nodebuffer' });
  expect(Buffer.isBuffer(data)).toBe(true);
  if (!(data instanceof Uint8Array)) throw new Error('Expected binary slide fixture.');
  const file = Buffer.from(data);
  await expect(hyperBotValidateDocument('deck.pptx', file)).resolves.toBe('pptx');
  const result = await hyperBotExtractDocument(file, 'pptx', signal);
  expect(result.text).toContain('First < & >');
  expect(result.text).toContain('Opening notes');
  expect(result.text.indexOf('First')).toBeLessThan(result.text.indexOf('Last slide'));
});

it('extracts DrawingML line breaks and resolves differently cased Office part names', async () => {
  const deck = new PptxGenJS();
  deck.addSlide().addText('First');
  const zip = await JSZip.loadAsync(await deck.write({ outputType: 'nodebuffer' }) as Buffer);
  const slidePath = 'ppt/slides/slide1.xml';
  const slide = await zip.file(slidePath)!.async('string');
  zip.remove(slidePath);
  zip.file('PPT/SLIDES/SLIDE1.XML', slide.replace('First</a:t>', 'First</a:t></a:r><a:br/><a:r><a:t>Second</a:t>'), { createFolders: false });
  const data = await zip.generateAsync({ type: 'nodebuffer' });
  await expect(hyperBotExtractDocument(data, 'pptx', signal)).resolves.toMatchObject({ text: expect.stringContaining('Slide 1\nFirst\nSecond') });
});

it.each([
  { name: 'file.txt', format: 'txt', text: 'Plain text' },
  { name: 'file.md', format: 'md', text: '# Heading' },
  { name: 'file.csv', format: 'csv', text: 'A,B\n1,2' },
  { name: 'file.json', format: 'json', text: '{"title":"Report"}' },
  { name: 'file.html', format: 'html', text: '<h1>Heading</h1>' },
])('generates and reads back $format', async input => {
  const { bytes: data, type } = await hyperBotGenerateFile(HyperBotCreateFile.parse(input));
  expect(hyperBotIdentifyDocument(input.name, data)).toBe(type);
  await expect(hyperBotExtractDocument(data, type, signal)).resolves.toEqual({ text: input.text, truncated: false });
});

it('generates and reads back structured Word headings, bullets and tables', async () => {
  const { bytes: data, type } = await hyperBotGenerateFile(HyperBotCreateFile.parse({
    name: 'סיכום.docx', format: 'docx', blocks: [
      { type: 'heading', text: 'Meeting notes', level: 2 }, { type: 'paragraph', text: 'Paragraph' },
      { type: 'bullets', items: ['Follow up'] }, { type: 'table', rows: [['Milestone', 'Owner'], ['Release', 'Team']] },
    ],
  }));
  await expect(hyperBotValidateDocument('סיכום.docx', data)).resolves.toBe('docx');
  const { text } = await hyperBotExtractDocument(data, type, signal);
  for (const value of ['Meeting notes', 'Paragraph', 'Follow up', 'Milestone', 'Release']) expect(text).toContain(value);
});

it('generates and reads back Excel formats, widths, headers and explicitly marked formulas', async () => {
  const { bytes: data, type } = await hyperBotGenerateFile(HyperBotCreateFile.parse({
    name: 'plan.xlsx', format: 'xlsx', sheets: [{ name: 'Budget', header: true, widths: [23, 18, 14],
      rows: [['Literal', 'Formula', 'Amount'], ['=1+1', { value: '=1+1', formula: true }, { value: 4, numberFormat: '0.00' }]] }],
  }));
  await expect(hyperBotValidateDocument('plan.xlsx', data)).resolves.toBe(type);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(new Uint8Array(data).buffer);
  const sheet = workbook.worksheets[0]!;
  expect(sheet.getCell('A2').value).toBe('=1+1');
  expect(sheet.getCell('B2').formula).toBe('1+1');
  expect(sheet.getCell('C2').numFmt).toBe('0.00');
  expect(sheet.getCell('A1').font.bold).toBe(true);
  expect(sheet.getColumn(1).width).toBe(23);
  await expect(hyperBotExtractDocument(data, type, signal)).resolves.toMatchObject({ text: expect.stringContaining('Sheet: Budget') });
});

it('generates and reads back PowerPoint titles, bullets, table cells and notes', async () => {
  const { bytes: data, type } = await hyperBotGenerateFile(HyperBotCreateFile.parse({
    name: 'brief.pptx', format: 'pptx', slides: [{ title: 'Status', bullets: ['On track'], table: [['Item', 'Update'], ['Release', 'Ready']], notes: 'Review timeline' }],
  }));
  await expect(hyperBotValidateDocument('brief.pptx', data)).resolves.toBe(type);
  const { text } = await hyperBotExtractDocument(data, type, signal);
  for (const value of ['Status', 'On track', 'Item', 'Ready', 'Review timeline']) expect(text).toContain(value);
});

it.each([
  [{ name: 'verify.docx', format: 'docx', blocks: [{ type: 'paragraph', text: 'Read back Word' }] }, { paragraphs: 1, preview: 'Read back Word' }],
  [{ name: 'verify.xlsx', format: 'xlsx', sheets: [{ name: 'Results', rows: [['Read back Excel']] }] }, { sheets: 1, preview: expect.stringContaining('Read back Excel') }],
  [{ name: 'verify.pptx', format: 'pptx', slides: [{ title: 'Read back PowerPoint' }] }, { slides: 1, preview: expect.stringContaining('Read back PowerPoint') }],
])('returns verification of the saved Office file', async (input, expected) => {
  const workspace = new HyperBotWorkspace(fixtureRoot());
  const create = hyperBotFileTools(workspace).find(tool => tool.name === 'bot_create_file')!;
  const result = await create.run(input, signal, null, { botId: 'scout', delivery: null });
  expect(result).toMatchObject({ file: { name: input.name }, verification: { readable: true, warnings: [], ...expected } });
  expect(workspace.list('scout')).toEqual([{ name: input.name, size: expect.any(Number) }]);
});

it('sends file tool schema patterns without nested character-class syntax', () => {
  const patterns: string[] = [];
  const collect = (value: unknown) => {
    if (!value || typeof value !== 'object') return;
    for (const [key, entry] of Object.entries(value)) {
      if (key === 'pattern' && typeof entry === 'string') patterns.push(entry);
      else collect(entry);
    }
  };
  for (const tool of hyperBotFileTools(new HyperBotWorkspace(fixtureRoot()))) collect(tool.parameters);
  expect(patterns).toContain('^[^\\\\/*?:\\[\\]]+$');
  // An unescaped `[` inside a class opens a nested class in Rust and Python 3.7+ style engines, which endpoints reject.
  for (const pattern of patterns) expect(pattern).not.toMatch(/\[\^?(?:\\.|[^\]\\])*(?<!\\)\[/);
});

it('serializes the same image as Chat Completions image_url and Responses input_image', async () => {
  const image = 'data:image/png;base64,' + png.toString('base64');
  const requests: { url: string; body: Record<string, unknown> }[] = [];
  const engine = new HyperBotsOpenAIEngine({
    endpoint: async () => ({ apiKey: '', baseUrl: 'https://example.test/v1', defaultModel: 'vision' }),
    fetch: async (url, init) => {
      requests.push({ url: String(url), body: JSON.parse(String(init?.body)) });
      return requests.length === 1
        ? Response.json({ error: { message: "Invalid type for 'input': expected a string, but got an object instead.", code: 'invalid_request_body' } }, { status: 400 })
        : Response.json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'Image received' }] }] });
    },
  });
  await expect(engine.complete({ model: 'vision', tools: [], messages: [{ role: 'user', content: 'Look', images: [image] }] }, signal))
    .resolves.toMatchObject({ message: { content: 'Image received' } });
  expect(requests[0]).toMatchObject({ url: expect.stringMatching(/chat\/completions$/), body: {
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Look' }, { type: 'image_url', image_url: { url: image } }] }],
  } });
  expect(requests[1]).toMatchObject({ url: expect.stringMatching(/responses$/), body: {
    input: [{ role: 'user', content: [{ type: 'input_text', text: 'Look' }, { type: 'input_image', image_url: image }] }],
  } });
});

it('pages document reads and scopes upload input, list, search and creation to the posting bot', async () => {
  const root = fixtureRoot();
  const stateFile = path.join(root, 'state.json');
  const workspace = new HyperBotWorkspace(root);
  workspace.create('scout', 'notes.md', Buffer.from('Old note.\n'), 'text');
  workspace.create('scribe', 'private.txt', Buffer.from('Other bot text'), 'text');
  const store = new HyperBotsStore(stateFile);
  const fileTools = hyperBotFileTools(workspace);
  const calls = [
    ['bot_list_files', {}],
    ['bot_read_file', { name: 'דוח.txt', offset: 12_500, limit: 500 }],
    ['bot_search_files', { query: 'paging sentinel' }],
    ['bot_create_file', { format: 'md', name: 'reply.md', text: '# Done' }],
    ['bot_apply_patch', { patch: patch('*** Update File: notes.md', '@@', '-Old note.', '+Updated note.') }],
  ];
  const complete = vi.fn<HyperBotsEngine['complete']>()
    .mockResolvedValueOnce({ message: { role: 'assistant', content: null, tool_calls: calls.map(([name, args], index) => ({
      id: 'tool_' + index, type: 'function', function: { name: String(name), arguments: JSON.stringify(args) },
    })) }, finishReason: 'tool_calls' })
    .mockResolvedValue(reply("Done.\n\n:artifact{path=notes.md label='Updated note'}"));
  const runtime = new HyperBotsRuntime({ store, workspace, engine: { complete }, tools: new HyperBotsTools(fileTools), defaultModel: async () => 'vision' });
  const input = {
    roomId: 'dm-scout', text: '', clientMessageId: randomUUID(),
    uploads: [{ name: 'דוח.txt', data: bytes('a'.repeat(12_500) + 'paging sentinel ' + 'b'.repeat(1000)) }, { name: 'photo.png', data: png }],
  };
  const posted = await runtime.post(input);
  await runtime.idle();
  const patchApproval = runtime.snapshot(input.roomId).approvals.find(row => row.tool === 'bot_apply_patch');
  expect(patchApproval).toMatchObject({ status: 'pending', card: [{ label: 'Update', value: 'files/notes.md' }] });
  expect(patchApproval?.turnId).toBeUndefined();
  expect(workspace.readFile({ botId: 'scout', name: 'notes.md' }).toString()).toBe('Old note.\n');
  runtime.decide(patchApproval!.id, true);
  await runtime.idle();
  expect(posted.message.attachments?.map(file => file.name)).toEqual(['דוח.txt', 'photo.png']);
  expect(complete.mock.calls[0]?.[0].messages[1]).toMatchObject({
    content: expect.stringContaining('Continue with bot_read_file'), images: [expect.stringMatching(/^data:image\/png;base64,/)],
  });
  const results = complete.mock.calls[1]?.[0].messages.filter(message => message.role === 'tool').map(message => message.content) ?? [];
  expect(results[0]).toContain('דוח.txt');
  expect(results[0]).not.toContain('private.txt');
  expect(results[1]).toContain('paging sentinel');
  expect(results[1]).toContain('nextOffset');
  expect(results[2]).toContain('paging sentinel');
  expect(results[2]).toContain('12500');
  const snapshot = runtime.snapshot(input.roomId);
  expect(snapshot.approvals.map(row => [row.tool, row.status])).toEqual(HYPER_BOT_FILE_TOOLS.map(tool => [tool, 'done']));
  expect(snapshot.messages.at(-1)?.attachments).toEqual([expect.objectContaining({ name: 'reply.md', botId: 'scout' })]);
  expect(snapshot.messages.at(-1)).toMatchObject({ text: 'Done.', artifacts: [expect.objectContaining({ name: 'notes.md', label: 'Updated note', botId: 'scout' })] });
  expect(workspace.readFile({ botId: 'scout', name: 'notes.md' }).toString()).toBe('Updated note.\n');
  expect(await runtime.post(input)).toMatchObject({ created: false, message: { id: posted.message.id } });
  await expect(runtime.post({ ...input, uploads: [{ name: 'other.txt', data: bytes('changed') }] })).rejects.toMatchObject({ code: 'conflict' });
  expect(workspace.list('scout')).toHaveLength(4);
  const restarted = new HyperBotsStore(stateFile);
  expect(restarted.getMessage(posted.message.id)?.attachments).toEqual(posted.message.attachments);
  expect(restarted.getMessage(snapshot.messages.at(-1)!.id)?.artifacts).toEqual(snapshot.messages.at(-1)?.artifacts);
  expect(fs.readFileSync(stateFile, 'utf8')).not.toContain('data:image/');
  await runtime.stop();
});

it('migrates structured personalization to files once and reads later owner edits', () => {
  const folder = fixtureRoot();
  const at = new Date().toISOString();
  const profile = { ...hyperBotEmptyProfile(), entries: [
    { id: randomUUID(), draft: { kind: 'memory' as const, category: 'tasks' as const, topic: 'Acceptance criteria', value: 'Include checks' }, updatedAt: at },
    { id: randomUUID(), draft: { kind: 'soul' as const, field: 'language' as const, value: 'Hebrew' }, updatedAt: at },
  ] };
  const notes = new HyperBotNotes(folder, profile);
  expect(notes.view()).toMatchObject({ memory: expect.stringContaining('Acceptance criteria (tasks): Include checks'), soul: expect.stringContaining('language: Hebrew') });
  fs.writeFileSync(path.join(folder, 'MEMORY.md'), '# Memory\n- Owner edit.\n');
  expect(new HyperBotNotes(folder, profile).view().memory).toBe('# Memory\n- Owner edit.\n');
  expect(fs.readFileSync(path.join(folder, 'SOUL.md'), 'utf8')).toContain('language: Hebrew');
});

it('includes a migrated multiline preference in structured context once and matches CRLF boundaries', () => {
  const folder = fixtureRoot();
  const value = 'Use a short intro.\nEnd with next steps.';
  const profile = { ...hyperBotEmptyProfile(), entries: [{ id: randomUUID(),
    draft: { kind: 'soul' as const, field: 'format' as const, value }, updatedAt: new Date().toISOString() }] };
  const notes = new HyperBotNotes(folder, profile);
  const initial = notes.view();
  const view = { ...initial, soul: initial.soul.replaceAll('\n', '\r\n') };
  expect(JSON.parse(notes.structuredContext(view, 'Write a recap.'))).toMatchObject({ soul: [{ field: 'format', preference: value }] });
  expect(notes.forPrompt(view, false).soul).not.toContain('Use a short intro.');
});

it('rejects an oversized reflection before changing the notes or the previous undo', () => {
  const notes = new HyperBotNotes(fixtureRoot(), hyperBotEmptyProfile());
  const initial = notes.view();
  expect(notes.reflect({ memory: initial.memory + '\n- Use short summaries.\n', soul: initial.soul }, initial.revision)).toBe(true);
  const current = notes.view();
  expect(notes.reflect({ memory: 'tag '.repeat(HYPER_BOT_NOTE_LENGTH), soul: '# New soul' }, current.revision)).toBe(false);
  expect(notes.view()).toEqual(current);
  expect(notes.undo(current.revision)).toMatchObject({ memory: initial.memory, soul: initial.soul });
});

it('supports reflection add, revise, removal, undo and secret filtering', () => {
  const notes = new HyperBotNotes(fixtureRoot(), hyperBotEmptyProfile());
  const baseline = notes.view();
  const before = notes.save({ memory: '# Memory\n- Use long summaries.\n- Include slide links.\n', soul: baseline.soul }, baseline.revision);
  const owner = 'Use short summaries and a warm tone. Leave slide links out.';
  const changes = [
    { file: 'memory', find: '- Use long summaries.', replace: '- Use short summaries.', quote: 'Use short summaries' },
    { file: 'memory', find: '- Include slide links.', replace: '', quote: 'Leave slide links out' },
    { file: 'soul', find: '', replace: '- Use a warm tone.', quote: 'a warm tone' },
    { file: 'soul', find: '', replace: '- Password: fixture-secret', quote: 'a warm tone' },
    { file: 'memory', find: '', replace: '- Invented preference.', quote: 'missing from owner text' },
  ];
  const updated = hyperBotApplyReflection(owner, before, JSON.stringify({ changes }))!;
  expect(updated.content.memory).toBe('# Memory\n- Use short summaries.\n');
  expect(updated.content.soul).toBe('# Soul\n- Use a warm tone.\n');
  expect(updated.summary).toContain('1 added, 1 revised, 1 removed');
  expect(hyperBotApplyReflection('My password is fixture-secret', before, JSON.stringify({ changes }))).toBeUndefined();
  expect(hyperBotApplyReflection('Remember that my card PIN is 4921.', before, JSON.stringify({ changes }))).toBeUndefined();
  expect(notes.reflect(updated.content, before.revision)).toBe(true);
  const current = notes.view();
  expect(current.canUndo).toBe(true);
  expect(() => notes.save({ memory: '', soul: 'API key: fixture' }, current.revision)).toThrow('credentials');
  expect(notes.undo(current.revision)).toMatchObject({ memory: before.memory, soul: before.soul, canUndo: false });
  expect(notes.reflect(updated.content, 'stale-revision')).toBe(false);
});

it('reflects after the reply, records activity, and loads files into the next model prompt', async () => {
  const dir = fixtureRoot();
  const store = new HyperBotsStore(path.join(dir, 'state.json'));
  const workspace = new HyperBotWorkspace(dir);
  let settle: (output: ReturnType<typeof reply>) => void = () => {};
  const reflected = new Promise<ReturnType<typeof reply>>(resolve => { settle = resolve; });
  const complete = vi.fn<HyperBotsEngine['complete']>()
    .mockResolvedValueOnce(reply('Understood.')).mockReturnValueOnce(reflected).mockResolvedValue(reply('Done.'));
  const runtime = new HyperBotsRuntime({ store, workspace, engine: { complete }, tools: new HyperBotsTools(hyperBotFileTools(workspace)), defaultModel: async () => 'model' });
  const roomId = 'dm-scout';
  const text = 'I prefer concise weekly summaries and a warm tone.';
  await runtime.post({ roomId, text, clientMessageId: randomUUID() });
  await vi.waitFor(() => expect(complete).toHaveBeenCalledTimes(2));
  expect(runtime.snapshot(roomId).messages.at(-1)?.text).toBe('Understood.');
  expect(runtime.snapshot(roomId).runs.at(-1)?.status).toBe('done');
  expect(runtime.snapshot(roomId).memoryActivity).toBeUndefined();
  settle(reply(JSON.stringify({
    changes: [
      { file: 'memory', find: '', replace: '- Prefer concise weekly summaries.', quote: 'I prefer concise weekly summaries' },
      { file: 'soul', find: '', replace: '- Use a warm tone.', quote: 'a warm tone' },
    ],
    suggestions: [{ draft: { kind: 'soul', field: 'detail', value: 'Prefer concise weekly summaries.' }, quote: text, signal: 'stated' }],
  })));
  await runtime.idle();
  expect(complete.mock.calls.slice(1).map(([input]) => input.messages[0]?.content?.split('\n')[0])).toEqual([
    expect.stringMatching(/^Review the completed Hyper-Bot turn/),
  ]);
  expect(runtime.notes('scout').memory).toContain('Prefer concise weekly summaries');
  expect(runtime.notes('scout').soul).toContain('Use a warm tone');
  expect(runtime.snapshot(roomId).memoryActivity?.[0]?.summary).toContain('Updated MEMORY.md');
  expect(runtime.personalization('scout').suggestions).toMatchObject([{ draft: { field: 'detail', value: 'Prefer concise weekly summaries.' } }]);
  await runtime.post({ roomId, text: 'Okay', clientMessageId: randomUUID() });
  await runtime.idle();
  expect(complete.mock.calls[2]?.[0].messages[0]?.content).toContain('MEMORY.md:\n# Memory\n- Prefer concise weekly summaries.');
  await runtime.stop();
});

it('preserves an explicit Off across clear and restart, even if the owner asks to remember something', async () => {
  const dir = fixtureRoot();
  const stateFile = path.join(dir, 'state.json');
  const workspace = new HyperBotWorkspace(dir);
  const complete = vi.fn<HyperBotsEngine['complete']>().mockResolvedValue(reply('Done.'));
  const create = () => new HyperBotsRuntime({ store: new HyperBotsStore(stateFile), workspace, engine: { complete },
    tools: new HyperBotsTools(hyperBotFileTools(workspace)), defaultModel: async () => 'model' });
  const first = create();
  const optedOut = first.savePersonalization({ botId: 'scout', revision: 0, change: { type: 'mode', mode: 'off' } });
  expect(first.savePersonalization({ botId: 'scout', revision: optedOut.revision, change: { type: 'clear' } }).mode).toBe('off');
  await first.stop();
  const reopened = create();
  expect(reopened.personalization('scout').mode).toBe('off');
  expect(reopened.personalization('scribe').mode).toBe('learn');
  await reopened.post({ roomId: 'dm-scout', text: 'Remember that I prefer concise weekly summaries.', clientMessageId: randomUUID() });
  await reopened.idle();
  expect(complete).toHaveBeenCalledTimes(1);
  expect(reopened.notes('scout').memory).toBe('# Memory\n');
  await reopened.stop();
});

it('keeps credential-bearing chat out of both automatic learning paths', async () => {
  const dir = fixtureRoot();
  const workspace = new HyperBotWorkspace(dir);
  const complete = vi.fn<HyperBotsEngine['complete']>().mockResolvedValue(reply('Done.'));
  const runtime = new HyperBotsRuntime({ store: new HyperBotsStore(null), workspace, engine: { complete },
    tools: new HyperBotsTools(hyperBotFileTools(workspace)), defaultModel: async () => 'model' });
  for (const text of ['My card PIN is 4921 and I prefer short updates.', 'My API key is fixture-secret and I prefer short updates.']) {
    await runtime.post({ roomId: 'dm-scout', text, clientMessageId: randomUUID() });
    await runtime.idle();
  }
  expect(complete).toHaveBeenCalledTimes(2);
  expect(runtime.notes('scout').memory).toBe('# Memory\n');
  expect(runtime.personalization('scout').suggestions).toEqual([]);
  await runtime.stop();
});
