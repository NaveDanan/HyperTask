import { afterEach, expect, it, vi } from 'vitest';
vi.mock('electron', () => ({ BrowserWindow: vi.fn(), session: {} }));

type Posted = { id: string; ok: boolean; value: unknown };

/** Runs the host page's script against a fake frame and answers one bridge call, the way the rehearsal window would. */
async function answer(method: string, args: unknown, mocks?: Record<string, Record<string, unknown>>): Promise<Posted & { error?: string }> {
  const { hyperTheatreHostPage } = await import('./HyperTheatreCheck');
  const page = hyperTheatreHostPage({ document: '', channel: 'c', theme: 'light', width: 1, height: 1, storage: {}, mocks }, 'en-US', []);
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

it('answers readSheet with the attached sheet the rehearsal read, and refuses a file the reader refused', async () => {
  const costs = { name: 'Costs', columns: ['Vendor', '</script>'], rows: [['Acme', 1]], rtl: false };
  const documents = { sheets: [{ name: 'costs.xlsx', size: 3, sheets: [costs] }, { name: 'old.xlsx', size: 2, error: 'unreadableDocument' }] };
  expect((await answer('documents.readSheet', { data: new Blob(['abc']), name: 'costs.xlsx' }, { documents })).value).toEqual({ sheets: [costs] });
  expect(await answer('documents.readSheet', { data: new Blob(['ab']), name: 'old.xlsx' }, { documents })).toEqual({ version: 1, channel: 'c', id: 'q', ok: false, error: 'unreadableDocument' });
});

it('starts the database stand-in with the rows it is given', async () => {
  const database = { db: { tables: { expenses: { fields: { title: 'text' }, rows: [{ id: 'r1', createdAt: 1, updatedAt: 1, '#seq': 1, title: 'Lunch' }] } } } };
  expect((await answer('db.query', { table: 'expenses' }, { database })).value).toEqual({ rows: [{ id: 'r1', createdAt: 1, updatedAt: 1, title: 'Lunch' }], total: 1 });
  // A table that exists already: the app's own seed is not written again.
  expect((await answer('db.schema', { table: 'expenses', fields: { title: 'text' } }, { database })).value).toMatchObject({ created: false });
});

it('starts the file library with the seeded files, bytes included', async () => {
  const { hyperTheatreLibraryFixtures } = await import('./HyperTheatreCheck');
  const files = hyperTheatreLibraryFixtures(new Date(2026, 0, 1));
  const listed = (await answer('library.list', {}, { files })).value as { id: string; name: string; size: number; data?: unknown }[];
  expect(listed.map(file => [file.name, file.size, file.data])).toEqual([['Q1 budget.csv', files.files[0]!.size, undefined], ['Whiteboard.png', files.files[1]!.size, undefined]]);
  const { data } = (await answer('library.get', { id: 'rehearsal-file-2' }, { files })).value as { data: Blob };
  expect(data).toBeInstanceOf(Blob);
  expect(data.type).toBe('image/png');
  expect(Buffer.from(await data.arrayBuffer()).subarray(1, 4).toString('latin1')).toBe('PNG');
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
