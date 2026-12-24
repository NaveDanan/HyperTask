import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HyperAppBytes, hyperAppContract, type HyperAppCallReply, type HyperAppCapabilityEvent } from '@shared/HyperAppCapabilities/HyperAppCapability';
import { createHyperAppHost, type HyperAppSender } from './HyperAppHost';
import { HYPER_APP_TRANSFER_LIMITS, type HyperAppTransferLimits } from './HyperAppTransfer';
import { hyperAppMain, type HyperAppServices } from './HyperAppMain';

const electron = vi.hoisted(() => ({ downloads: '', userData: '', showSaveDialog: vi.fn(), showOpenDialog: vi.fn() }));
vi.mock('electron', () => ({ app: { getPath: (name: string) => name === 'userData' ? electron.userData : electron.downloads }, dialog: { showSaveDialog: electron.showSaveDialog, showOpenDialog: electron.showOpenDialog } }));
const { hyperAppFilesMain, hyperAppSafeTsv, hyperAppSaveCopy } = await import('./HyperAppFiles');
const { hyperBotSafeCsv } = await import('../HyperBotSpreadsheetSafety');

let dir: string, out: string, support: string;
beforeEach(async () => {
  dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'hyper-app-files-'));
  out = path.join(dir, 'out'); support = path.join(dir, 'support');
  await fsp.mkdir(out); await fsp.mkdir(support);
  electron.downloads = out; electron.userData = path.join(dir, 'user-data');
  electron.showSaveDialog.mockReset();
});
afterEach(() => fsp.rm(dir, { recursive: true, force: true }));

async function staged(content: string | Uint8Array, type = '') {
  const file = path.join(dir, randomUUID());
  await fsp.writeFile(file, content);
  return new HyperAppBytes(file, typeof content === 'string' ? Buffer.byteLength(content) : content.byteLength, type);
}
const signal = () => new AbortController().signal;

describe('hyperAppSaveCopy', () => {
  it('copies the bytes to the chosen path', async () => {
    const bytes = new Uint8Array([137, 80, 78, 71, 0, 1, 2, 3]);
    await hyperAppSaveCopy(await staged(bytes), path.join(out, 'a.png'), [support], signal());
    expect(new Uint8Array(await fsp.readFile(path.join(out, 'a.png')))).toEqual(bytes);
    expect((await fsp.readdir(out)).filter(name => name.endsWith('.part'))).toEqual([]);
  });

  it('checks the type on the path the person chose, not the name the app suggested', async () => {
    for (const name of ['a.exe', 'a.html', 'a.png.lnk', 'a', 'a.svg']) {
      await expect(hyperAppSaveCopy(await staged('x'), path.join(out, name), [support], signal())).rejects.toMatchObject({ code: 'unsupportedType' });
    }
    expect(await fsp.readdir(out)).toEqual([]);
  });

  it('never writes inside HyperTask data', async () => {
    await expect(hyperAppSaveCopy(await staged('x'), path.join(support, 'a.txt'), [support], signal())).rejects.toMatchObject({ code: 'notHere' });
    await fsp.mkdir(path.join(support, 'deep'));
    await expect(hyperAppSaveCopy(await staged('x'), path.join(support, 'deep', 'a.txt'), [support], signal())).rejects.toMatchObject({ code: 'notHere' });
    // A name that starts with two dots is still inside.
    await expect(hyperAppSaveCopy(await staged('x'), path.join(support, '..report.txt'), [support], signal())).rejects.toMatchObject({ code: 'notHere' });
    expect(existsSync(path.join(support, 'a.txt'))).toBe(false);
  });

  it('neutralises spreadsheet formulas in CSV and TSV', async () => {
    await hyperAppSaveCopy(await staged('name,total\n=1+2,-5\n@cmd,+x\n'), path.join(out, 'a.csv'), [support], signal());
    expect(await fsp.readFile(path.join(out, 'a.csv'), 'utf8')).toBe("name,total\n'=1+2,-5\n'@cmd,'+x\n");
    await hyperAppSaveCopy(await staged('a\tb\n=SUM(A1)\t-3\n'), path.join(out, 'a.tsv'), [support], signal());
    expect(await fsp.readFile(path.join(out, 'a.tsv'), 'utf8')).toBe("a\tb\n'=SUM(A1)\t-3\n");
    expect(hyperAppSafeTsv('-x\t-1.5e3\r\n+1')).toBe("'-x\t-1.5e3\r\n'+1");
    // Quoted cells and rows that end at a lone CR are guarded too.
    expect(hyperAppSafeTsv('"=1+2"\t"-4"\ra\r=HYPERLINK(1)')).toBe('"\'=1+2"\t"-4"\ra\r\'=HYPERLINK(1)');
    expect(hyperAppSafeTsv('\uFEFF"=1+2"\tb')).toBe('\uFEFF"\'=1+2"\tb');
    // Line breaks and tabs inside quotes belong to the cell; a cell that starts with text is kept as is.
    expect(hyperAppSafeTsv('"memo\n-5"\t42\n"a\tb"\t"=x\ny"\n')).toBe('"memo\n-5"\t42\n"a\tb"\t"\'=x\ny"\n');
  });

  it.skipIf(process.platform === 'win32')('treats a backslash as part of a file name where it is one', async () => {
    await expect(hyperAppSaveCopy(await staged('x'), path.join(support, '..\\report.txt'), [support], signal())).rejects.toMatchObject({ code: 'notHere' });
  });

  it('refuses a table that is not UTF-8 text instead of saving it damaged', async () => {
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('שם\tסכום\n', 'utf16le')]);
    await expect(hyperAppSaveCopy(await staged(new Uint8Array(utf16)), path.join(out, 'a.tsv'), [support], signal())).rejects.toMatchObject({ code: 'unsupportedType' });
    // UTF-16 without a byte order mark: valid UTF-8 bytes, but full of NULs.
    await expect(hyperAppSaveCopy(await staged(new Uint8Array(Buffer.from('a,b\n', 'utf16le'))), path.join(out, 'a.csv'), [support], signal())).rejects.toMatchObject({ code: 'unsupportedType' });
    expect(await fsp.readdir(out)).toEqual([]);
    // A UTF-8 byte order mark is kept.
    await hyperAppSaveCopy(await staged('\uFEFFa,=1\n'), path.join(out, 'b.csv'), [support], signal());
    expect(await fsp.readFile(path.join(out, 'b.csv'), 'utf8')).toBe("\uFEFFa,'=1\n");
  });

  it('guards a quoted cell of ten million characters without running out of stack', () => {
    const long = 'a'.repeat(10_000_000);
    expect(hyperAppSafeTsv('"=' + long + '"\tb').length).toBe(long.length + 6);
    expect(hyperBotSafeCsv('"=' + long + '",b').length).toBe(long.length + 4);
  });

  it('writes nothing once the call was cancelled', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(hyperAppSaveCopy(await staged('x'), path.join(out, 'a.txt'), [support], controller.signal)).rejects.toBeDefined();
    expect(await fsp.readdir(out)).toEqual([]);
  });

  it('stops retrying the final rename once the call is cancelled', async () => {
    const controller = new AbortController();
    const rename = vi.spyOn(fsp, 'rename').mockImplementationOnce(async () => {
      controller.abort();
      throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    });
    try {
      await expect(hyperAppSaveCopy(await staged('x'), path.join(out, 'a.txt'), [support], controller.signal)).rejects.toBeDefined();
      expect(rename).toHaveBeenCalledTimes(1);
      expect(await fsp.readdir(out)).toEqual([]);
    } finally { rename.mockRestore(); }
  });

  it.runIf(process.platform === 'win32')('marks the file as coming from outside this computer', async () => {
    await hyperAppSaveCopy(await staged('x'), path.join(out, 'a.txt'), [support], signal());
    expect(await fsp.readFile(path.join(out, 'a.txt') + ':Zone.Identifier', 'utf8')).toContain('ZoneId=3');
  });
});

describe('files.save through the host', () => {
  const window = { isDestroyed: () => false };
  const sender: HyperAppSender = { id: 1, send: () => {}, isDestroyed: () => false };
  function setup() {
    const host = createHyperAppHost({
      modules: [hyperAppFilesMain], services: { supportDirectory: support, window: () => window } as unknown as HyperAppServices,
      trusted: { isTrustedSender: () => true }, identity: async () => ({ authType: 1, userId: '1', workspaceId: 'w' }), log: () => {},
    });
    const op = (raw: object) => host.handle({ sender }, raw);
    return {
      host, op,
      async save(name: string, content: string, extra: object = {}) {
        const session = ((await op({ op: 'open', appId: randomUUID(), name: 'Test', workspaceId: 'w', locale: 'en-US' })) as { value: { session: string } }).value.session;
        const put = (await op({ op: 'put', session, type: 'text/plain', bytes: new TextEncoder().encode(content) })) as { value: { upload: string } };
        const id = randomUUID();
        return { session, id, reply: op({ op: 'call', session, id, mode: 'saved', method: 'files.save', args: { name, data: null }, blobs: [{ path: ['data'], upload: put.value.upload }], gestureAgeMs: 10, ...extra }) as Promise<HyperAppCallReply> };
      },
    };
  }

  it('saves to the path chosen in the Save dialog, which suggests the Downloads folder', async () => {
    const { save } = setup();
    electron.showSaveDialog.mockResolvedValue({ canceled: false, filePath: path.join(out, 'chosen.txt') });
    expect(await (await save('report.txt', 'hello')).reply).toEqual({ ok: true, value: { saved: true, name: 'chosen.txt' }, blobs: [] });
    expect(await fsp.readFile(path.join(out, 'chosen.txt'), 'utf8')).toBe('hello');
    expect(electron.showSaveDialog).toHaveBeenCalledWith(window, expect.objectContaining({ defaultPath: path.join(out, 'report.txt'), filters: [{ name: 'TXT', extensions: ['txt'] }] }));
  });

  it("refuses a path inside Electron's own data folder", async () => {
    const { save } = setup();
    await fsp.mkdir(path.join(electron.userData, 'hyper-voice'), { recursive: true });
    electron.showSaveDialog.mockResolvedValue({ canceled: false, filePath: path.join(electron.userData, 'hyper-voice', 'settings.json') });
    expect(await (await save('a.json', '{}')).reply).toEqual({ ok: false, error: 'notHere' });
    expect(existsSync(path.join(electron.userData, 'hyper-voice', 'settings.json'))).toBe(false);
  });

  it('answers saved false when the person cancels the dialog', async () => {
    const { save } = setup();
    electron.showSaveDialog.mockResolvedValue({ canceled: true, filePath: '' });
    expect(await (await save('a.txt', 'x')).reply).toMatchObject({ ok: true, value: { saved: false } });
  });

  it('needs a recent click, is refused in preview, and rejects unsafe names', async () => {
    const { save } = setup();
    expect(await (await save('a.txt', 'x', { gestureAgeMs: undefined })).reply).toEqual({ ok: false, error: 'needsClick' });
    expect(await (await save('a.txt', 'x', { gestureAgeMs: 400_000 })).reply).toEqual({ ok: false, error: 'needsClick' });
    expect(await (await save('a.txt', 'x', { mode: 'preview' })).reply).toEqual({ ok: false, error: 'notInPreview' });
    expect(await (await save('../a.txt', 'x')).reply).toEqual({ ok: false, error: 'badRequest' });
    expect(electron.showSaveDialog).not.toHaveBeenCalled();
  });

  it('opens one dialog at a time per window', async () => {
    const { save } = setup();
    let close!: (value: unknown) => void;
    electron.showSaveDialog.mockReturnValueOnce(new Promise(resolve => { close = resolve; }));
    const first = await save('a.txt', 'x');
    await vi.waitFor(() => expect(electron.showSaveDialog).toHaveBeenCalledTimes(1));
    expect(await (await save('b.txt', 'y')).reply).toEqual({ ok: false, error: 'busy' });
    close({ canceled: true });
    expect(await first.reply).toMatchObject({ ok: true, value: { saved: false } });
  });

  it('writes nothing when the call is cancelled while the dialog is open', async () => {
    const { save, op } = setup();
    let close!: (value: unknown) => void;
    electron.showSaveDialog.mockReturnValueOnce(new Promise(resolve => { close = resolve; }));
    const call = await save('a.txt', 'x');
    await vi.waitFor(() => expect(electron.showSaveDialog).toHaveBeenCalled());
    await op({ op: 'cancel', session: call.session, id: call.id });
    expect(await call.reply).toEqual({ ok: false, error: 'cancelled' });
    close({ canceled: false, filePath: path.join(out, 'late.txt') });
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(existsSync(path.join(out, 'late.txt'))).toBe(false);
  });
});

describe('the file library through the host', () => {
  const window = { isDestroyed: () => false };
  /** Another capability's bytes, which the storage limit counts too. */
  const elsewhere = { bytes: 0 };
  const other = hyperAppMain(hyperAppContract({ id: 'database', methods: {}, manifest: [], prompt: '', mock: {} }), () => ({ handlers: {}, usage: async () => elsewhere.bytes }));
  const appId = randomUUID();
  beforeEach(() => { elsewhere.bytes = 0; });

  function setup(transfer?: HyperAppTransferLimits) {
    const events: HyperAppCapabilityEvent[] = [];
    const sender: HyperAppSender = { id: 2, send: (_channel, event) => { events.push(event as HyperAppCapabilityEvent); }, isDestroyed: () => false };
    const host = createHyperAppHost({
      modules: [hyperAppFilesMain, other], services: { supportDirectory: support, window: () => window } as unknown as HyperAppServices,
      trusted: { isTrustedSender: () => true }, identity: async () => ({ authType: 1, userId: '1', workspaceId: 'w' }), log: () => {}, transfer,
    });
    const op = (raw: object) => host.handle({ sender }, raw) as Promise<{ ok: boolean; value?: any; error?: string }>;
    const open = async () => (await op({ op: 'open', appId, name: 'Test', workspaceId: 'w', locale: 'en-US' })).value.session as string;
    const call = async (session: string, mode: string, method: string, args: object, content?: string, extra: object = {}) => {
      const blobs = [];
      if (content !== undefined) {
        const put = await op({ op: 'put', session, type: 'text/plain', bytes: new TextEncoder().encode(content) });
        blobs.push({ path: ['data'], upload: put.value.upload });
      }
      return op({ op: 'call', session, id: randomUUID(), mode, method, args: content === undefined ? args : { ...args, data: null }, blobs, gestureAgeMs: 10, ...extra }) as Promise<HyperAppCallReply>;
    };
    const value = async (reply: Promise<HyperAppCallReply>) => { const result = await reply; if (!result.ok) throw new Error(result.error); return result.value as any; };
    const bytes = async (session: string, reply: Promise<HyperAppCallReply>) => {
      const result = await reply;
      if (!result.ok) throw new Error(result.error);
      const read = await op({ op: 'read', session, handle: result.blobs[0].handle, offset: 0 });
      return new TextDecoder().decode(read.value as Uint8Array);
    };
    return { host, op, open, call, value, bytes, events };
  }
  const names = (files: { name: string }[]) => files.map(file => file.name);

  it('keeps files across sessions and hands their bytes back', async () => {
    const { open, call, value, bytes, events } = setup();
    const session = await open();
    const file = await value(call(session, 'saved', 'library.put', { name: 'notes.txt' }, 'hello'));
    expect(file).toMatchObject({ name: 'notes.txt', type: 'text/plain', size: 5 });
    expect(events).toContainEqual(expect.objectContaining({ type: 'event', event: 'files.changed' }));
    const later = await open();
    expect(names(await value(call(later, 'saved', 'library.list', {})))).toEqual(['notes.txt']);
    expect(await bytes(later, call(later, 'saved', 'library.get', { id: file.id }))).toBe('hello');
    expect(await value(call(later, 'saved', 'library.usage', {}))).toEqual({ used: 5, quota: 500 * 1024 * 1024, count: 1 });
    expect(await call(later, 'saved', 'library.put', { name: '../x.txt' }, 'x')).toEqual({ ok: false, error: 'badRequest' });
    expect(await call(later, 'saved', 'library.get', { id: randomUUID() })).toEqual({ ok: false, error: 'notFound' });
  });

  it('answers busy to file reads in parallel past the bytes not read yet, and frees the room once read', async () => {
    const { open, call, value, op } = setup({ ...HYPER_APP_TRANSFER_LIMITS, offers: 15 });
    const session = await open();
    const a = await value(call(session, 'saved', 'library.put', { name: 'a.txt' }, '0123456789'));
    const b = await value(call(session, 'saved', 'library.put', { name: 'b.txt' }, 'abcdefghij'));
    const [first, second] = await Promise.all([call(session, 'saved', 'library.get', { id: a.id }), call(session, 'saved', 'library.get', { id: b.id })]);
    const held = first.ok ? first : second;
    if (!held.ok) throw new Error('both reads were refused');
    expect(first.ok ? second : first).toEqual({ ok: false, error: 'busy' });
    await op({ op: 'read', session, handle: held.blobs[0]!.handle, offset: 0 });
    // Reading a file is safe to ask again: once the first is read, the refused one succeeds.
    expect(await call(session, 'saved', 'library.get', { id: (first.ok ? b : a).id })).toMatchObject({ ok: true });
  });

  it('holds draft changes until Save app, drops them on Cancel, and keeps previews apart', async () => {
    const { op, open, call, value, events } = setup();
    const session = await open();
    await value(call(session, 'draft', 'library.put', { name: 'draft.txt' }, 'd'));
    expect(events).toContainEqual({ type: 'dirty', appId, value: true });
    expect(names(await value(call(session, 'saved', 'library.list', {})))).toEqual([]);
    expect(names(await value(call(session, 'draft', 'library.list', {})))).toEqual(['draft.txt']);
    expect((await op({ op: 'commit', appId, workspaceId: 'w' })).ok).toBe(true);
    expect(names(await value(call(session, 'saved', 'library.list', {})))).toEqual(['draft.txt']);
    expect(events.at(-1)).toEqual({ type: 'dirty', appId, value: false });

    await value(call(session, 'draft', 'library.put', { name: 'cancelled.txt' }, 'c'));
    // The app's window may stay open across Cancel: it is told to list its files again.
    const told = () => events.filter(event => event.type === 'event' && event.event === 'files.changed').length;
    const before = told();
    await op({ op: 'discard', appId, workspaceId: 'w' });
    expect(told()).toBe(before + 1);
    expect(names(await value(call(session, 'draft', 'library.list', {})))).toEqual(['draft.txt']);

    const preview = await open();
    await value(call(preview, 'preview', 'library.put', { name: 'preview.txt' }, 'p'));
    expect(names(await value(call(preview, 'preview', 'library.list', {})))).toEqual(['draft.txt', 'preview.txt']);
    expect(names(await value(call(session, 'saved', 'library.list', {})))).toEqual(['draft.txt']);
    await op({ op: 'close', session: preview });
    expect(names(await value(call(session, 'draft', 'library.list', {})))).toEqual(['draft.txt']);
  });

  it('asks once before storing past 500 MB, refuses past 5 GB, and never asks in a preview', async () => {
    const { op, open, call, value, events } = setup();
    const session = await open();
    elsewhere.bytes = 500 * 1024 * 1024 - 2;
    await value(call(session, 'saved', 'library.put', { name: 'fits.txt' }, 'ab'));
    expect(await call(session, 'preview', 'library.put', { name: 'big.txt' }, 'x')).toEqual({ ok: false, error: 'filesFull' });
    expect(await call(session, 'saved', 'library.put', { name: 'big.txt' }, 'x', { gestureAgeMs: undefined })).toEqual({ ok: false, error: 'needsClick' });
    const asked = call(session, 'saved', 'library.put', { name: 'big.txt' }, 'x');
    await vi.waitFor(() => expect(events.some(event => event.type === 'ask')).toBe(true));
    const ask = events.find(event => event.type === 'ask') as Extract<HyperAppCapabilityEvent, { type: 'ask' }>;
    expect(ask.card.title).toEqual({ key: 'hyperApps.cap.files.ask', values: { app: 'Test' } });
    await op({ op: 'answer', session, ask: ask.ask, answer: 'allow' });
    expect(await asked).toMatchObject({ ok: true, value: { name: 'big.txt' } });
    expect(await value(call(session, 'saved', 'library.usage', {}))).toMatchObject({ quota: 5 * 1024 * 1024 * 1024, count: 2 });
    elsewhere.bytes = 5 * 1024 * 1024 * 1024;
    expect(await call(session, 'saved', 'library.put', { name: 'huge.txt' }, 'x')).toEqual({ ok: false, error: 'filesFull' });
    expect(events.filter(event => event.type === 'ask')).toHaveLength(1);
  });

  it('shows the draft files in a preview while a change builds', async () => {
    const { open, call, value } = setup();
    const session = await open();
    await value(call(session, 'draft', 'library.put', { name: 'draft.txt' }, 'd'));
    const preview = await open();
    expect(names(await value(call(preview, 'preview', 'library.list', {})))).toEqual(['draft.txt']);
    await value(call(preview, 'preview', 'library.put', { name: 'preview.txt' }, 'p'));
    expect(names(await value(call(session, 'draft', 'library.list', {})))).toEqual(['draft.txt']);
  });

  it('asks for more storage when a saved file fits alone but not with the draft that Save app will apply', async () => {
    const { open, call, value } = setup();
    const session = await open();
    elsewhere.bytes = 500 * 1024 * 1024 - 2;
    await value(call(session, 'draft', 'library.put', { name: 'draft.txt' }, 'ab'));
    // Asking needs a click: the call reaches the question instead of being refused as full.
    expect(await call(session, 'saved', 'library.put', { name: 'saved.txt' }, 'x', { gestureAgeMs: undefined })).toEqual({ ok: false, error: 'needsClick' });
  });

  it('remembers a refusal of more storage until the person asks again', async () => {
    const { op, open, call, events } = setup();
    const session = await open();
    elsewhere.bytes = 500 * 1024 * 1024;
    const asked = call(session, 'saved', 'library.put', { name: 'big.txt' }, 'x');
    await vi.waitFor(() => expect(events.some(event => event.type === 'ask')).toBe(true));
    const ask = events.find(event => event.type === 'ask') as Extract<HyperAppCapabilityEvent, { type: 'ask' }>;
    await op({ op: 'answer', session, ask: ask.ask, answer: 'deny' });
    expect(await asked).toEqual({ ok: false, error: 'denied' });
    expect(await call(session, 'saved', 'library.put', { name: 'big.txt' }, 'x')).toEqual({ ok: false, error: 'denied' });
    expect((await op({ op: 'revoke', appId, workspaceId: 'w', grant: 'files.large' })).ok).toBe(true);
    void call(session, 'saved', 'library.put', { name: 'big.txt' }, 'x');
    await vi.waitFor(() => expect(events.filter(event => event.type === 'ask')).toHaveLength(2));
  });

  it('saves a kept file through the Save dialog without a trip through the app', async () => {
    const { open, call, value } = setup();
    const session = await open();
    const file = await value(call(session, 'saved', 'library.put', { name: 'notes.txt' }, 'kept bytes'));
    electron.showSaveDialog.mockResolvedValue({ canceled: false, filePath: path.join(out, 'copy.txt') });
    expect(await value(call(session, 'saved', 'files.save', { name: 'notes.txt', id: file.id }))).toEqual({ saved: true, name: 'copy.txt' });
    expect(await fsp.readFile(path.join(out, 'copy.txt'), 'utf8')).toBe('kept bytes');
    expect(await call(session, 'saved', 'files.save', { name: 'a.txt', id: randomUUID() })).toEqual({ ok: false, error: 'notFound' });
    expect(await call(session, 'saved', 'files.save', { name: 'a.txt' })).toEqual({ ok: false, error: 'badRequest' });
  });

  it('saves the files after one it cannot copy, and says not all were saved', async () => {
    const { op, open, call, value } = setup();
    const session = await open();
    // The library lists newest first: bad.csv, added last, is copied first, so b.txt shows the loop went on.
    await value(call(session, 'saved', 'library.put', { name: 'b.txt' }, 'hi'));
    await new Promise(resolve => setTimeout(resolve, 20));
    await value(call(session, 'saved', 'library.put', { name: 'bad.csv' }, 'a\u0000b'));
    const folder = path.join(out, 'partial');
    await fsp.mkdir(folder);
    electron.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [folder] });
    expect(await op({ op: 'act', appId, workspaceId: 'w', capability: 'files', row: '*', action: 'saveAll' })).toMatchObject({ ok: false, error: 'notAllSaved' });
    expect(await fsp.readdir(folder)).toEqual(['b.txt']);
    // Closing the folder picker saves nothing: a stop, which Delete must not take for all saved.
    electron.showOpenDialog.mockResolvedValue({ canceled: true, filePaths: [] });
    expect(await op({ op: 'act', appId, workspaceId: 'w', capability: 'files', row: '*', action: 'saveAll' })).toMatchObject({ ok: false, error: 'cancelled' });
  });

  it('lists files in the access panel, saves all of them, deletes after a second click, and goes with the app', async () => {
    const { op, open, call, value } = setup();
    const session = await open();
    await value(call(session, 'saved', 'library.put', { name: 'a.txt' }, 'a'));
    await value(call(session, 'saved', 'library.put', { name: 'tool.exe' }, 'b'));
    const panel = (await op({ op: 'panel', appId, workspaceId: 'w' })).value;
    const rows = panel.sections.find((section: { capability: string }) => section.capability === 'files').rows;
    expect(rows[0]).toMatchObject({ id: '*', label: { key: 'hyperApps.cap.files.summary', values: { count: 2 } } });
    expect(rows.find((row: { label: { values: { name: string } } }) => row.label.values?.name === 'tool.exe').actions.map((action: { id: string }) => action.id)).toEqual(['delete']);

    const folder = path.join(out, 'folder');
    await fsp.mkdir(folder);
    await fsp.writeFile(path.join(folder, 'a.txt'), 'already here');
    electron.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [folder] });
    // tool.exe cannot be saved: the rest is copied, and the action says it was incomplete.
    expect(await op({ op: 'act', appId, workspaceId: 'w', capability: 'files', row: '*', action: 'saveAll' })).toMatchObject({ ok: false, error: 'notAllSaved' });
    expect((await fsp.readdir(folder)).sort()).toEqual(['a (2).txt', 'a.txt']);
    expect(await fsp.readFile(path.join(folder, 'a.txt'), 'utf8')).toBe('already here');
    // A folder that can be written but not listed: nothing is copied, so no file there can be replaced.
    const readdir = fsp.readdir.bind(fsp);
    const unlisted = vi.spyOn(fsp, 'readdir').mockImplementation(((target: string, ...rest: unknown[]) =>
      target === folder ? Promise.reject(Object.assign(new Error('denied'), { code: 'EACCES' })) : (readdir as (...args: unknown[]) => unknown)(target, ...rest)) as never);
    try {
      expect((await op({ op: 'act', appId, workspaceId: 'w', capability: 'files', row: '*', action: 'saveAll' })).ok).toBe(false);
    } finally { unlisted.mockRestore(); }
    expect((await fsp.readdir(folder)).sort()).toEqual(['a (2).txt', 'a.txt']);
    expect(await fsp.readFile(path.join(folder, 'a.txt'), 'utf8')).toBe('already here');

    expect((await op({ op: 'act', appId, workspaceId: 'w', capability: 'files', row: '*', action: 'confirmDeleteAll' })).ok).toBe(false);
    await op({ op: 'act', appId, workspaceId: 'w', capability: 'files', row: '*', action: 'deleteAll' });
    const asking = (await op({ op: 'panel', appId, workspaceId: 'w' })).value.sections[0].rows[0];
    expect(asking.actions.map((action: { id: string }) => action.id)).toEqual(['confirmDeleteAll', 'keep']);
    await op({ op: 'act', appId, workspaceId: 'w', capability: 'files', row: '*', action: 'confirmDeleteAll' });
    expect(await value(call(session, 'saved', 'library.list', {}))).toEqual([]);

    await value(call(session, 'saved', 'library.put', { name: 'c.txt' }, 'c'));
    const appDir = path.join(support, 'hyper_apps');
    expect((await op({ op: 'forget', appId, workspaceId: 'w' })).ok).toBe(true);
    const left: string[] = [];
    const walk = async (at: string) => { for (const entry of await fsp.readdir(at, { withFileTypes: true })) { const next = path.join(at, entry.name); if (entry.isDirectory()) await walk(next); else left.push(next); } };
    await walk(appDir);
    expect(left).toEqual([]);
  });
});
