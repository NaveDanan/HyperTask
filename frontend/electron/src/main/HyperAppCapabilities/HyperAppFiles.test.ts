import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HyperAppBytes, type HyperAppCallReply } from '@shared/HyperAppCapabilities/HyperAppCapability';
import { createHyperAppHost, type HyperAppSender } from './HyperAppHost';
import type { HyperAppServices } from './HyperAppMain';

const electron = vi.hoisted(() => ({ downloads: '', userData: '', showSaveDialog: vi.fn() }));
vi.mock('electron', () => ({ app: { getPath: (name: string) => name === 'userData' ? electron.userData : electron.downloads }, dialog: { showSaveDialog: electron.showSaveDialog } }));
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
