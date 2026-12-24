import { afterEach, expect, it, vi } from 'vitest';
vi.mock('electron', () => ({ BrowserWindow: vi.fn(), session: {} }));

type Posted = { id: string; ok: boolean; value: unknown };

/** Runs the host page's script against a fake frame and answers one bridge call, the way the rehearsal window would. */
async function answer(method: string, args: unknown): Promise<Posted> {
  const { hyperTheatreHostPage } = await import('./HyperTheatreCheck');
  const page = hyperTheatreHostPage({ document: '', channel: 'c', theme: 'light', width: 1, height: 1, storage: {} }, 'en-US', []);
  const script = page.slice(page.indexOf('<script>') + 8, page.lastIndexOf('</script>'));
  const posted: Posted[] = [], listeners: ((event: unknown) => void)[] = [];
  const frame = { addEventListener() {}, srcdoc: '', contentWindow: { postMessage: (message: Posted) => posted.push(message) } };
  new Function('document', 'addEventListener', 'window', script)(
    { querySelector: () => frame }, (_type: string, listener: (event: unknown) => void) => listeners.push(listener), {});
  for (const listener of listeners) listener({ source: frame.contentWindow, origin: 'null', data: { version: 1, channel: 'c', id: 'q', method, args } });
  expect(posted).toHaveLength(1);
  return posted[0];
}

afterEach(() => { vi.doUnmock('@shared/HyperAppCapabilities/HyperAppCapabilityIndex'); vi.resetModules(); });

it('answers capability calls from the contract mocks, so files.save rehearses as { saved } and not true', async () => {
  expect(await answer('files.save', { name: 'report.csv' })).toEqual({ version: 1, channel: 'c', id: 'q', ok: true, value: { saved: true, name: 'report.csv' } });
});

it('keeps the bridge answers that are not capabilities', async () => {
  expect((await answer('clipboard.write', { text: 'x' })).value).toBe(true);
  expect((await answer('project.tasks', {})).value).toEqual([]);
  expect((await answer('unknown.method', {})).value).toBeNull();
});

it('posts a Blob a mock returns as it is', async () => {
  vi.doMock('@shared/HyperAppCapabilities/HyperAppCapabilityIndex', async importOriginal => ({
    ...await importOriginal<object>(),
    hyperAppMockScript: () => "const hyperMock=(method)=>method==='test.blob'?new Blob(['hi'],{type:'text/plain'}):undefined;",
  }));
  const { value } = await answer('test.blob', {});
  expect(value).toBeInstanceOf(Blob);
  expect(await (value as Blob).text()).toBe('hi');
});
