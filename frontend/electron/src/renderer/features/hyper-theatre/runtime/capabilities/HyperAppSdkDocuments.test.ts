// @vitest-environment happy-dom
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installObjectUrlRegistry } from '../HyperTheatreFiles';
import { DocumentView, editPdf, hyperDocumentHtml, makeDocument, makePdf, makeSheet, openPdf, readDocument, readSheet } from './HyperAppSdkDocuments';

type Call = { method: string; args: unknown };
function host(reply: (call: Call) => unknown) {
  const calls: Call[] = [];
  vi.stubGlobal('hyper', { invoke: async (method: string, args: unknown) => { calls.push({ method, args }); return reply({ method, args }); } });
  return calls;
}
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

/** A canvas that records the size it was drawn at and encodes to an empty Blob of the asked type. */
function pictures(size: { width: number; height: number }) {
  const drawn: number[][] = [];
  vi.stubGlobal('createImageBitmap', async (blob: Blob) => { if (blob.type === 'text/plain') throw new Error('not a picture'); return { ...size, close() {} }; });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ fillRect() {}, drawImage: (_: unknown, ...at: number[]) => drawn.push(at) } as never);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done: BlobCallback, type?: string) => done(new Blob(['p'], { type })));
  return drawn;
}

describe('documents SDK', () => {
  it('sends record rows as arrays in column order, the union of keys, with dates as text', async () => {
    const out = new Blob(['x']);
    const calls = host(() => ({ data: out }));
    expect(await makeSheet('report.xlsx', [{ a: 1, b: new Date(2026, 2, 1) }, { b: null, c: true, a: undefined }])).toBe(out);
    expect(calls[0]).toEqual({ method: 'documents.makeSheet', args: { format: 'xlsx', sheets: [{ name: 'Sheet1', columns: ['a', 'b', 'c'], rows: [[1, '2026-03-01', null], [null, null, true]] }] } });
    await makeSheet('people.CSV', [{ name: 'Tabs', rows: [['x', 2]], columns: ['A', 'B'], rtl: true }, { rows: [] }]);
    expect(calls[1]!.args).toEqual({ format: 'csv', sheets: [{ name: 'Tabs', columns: ['A', 'B'], rows: [['x', 2]], rtl: true }, { name: 'Sheet2', columns: [], rows: [] }] });
    await expect(makeSheet('report.pdf', [])).rejects.toMatchObject({ code: 'unsupportedType' });
  });

  it('gives rows keyed by column and errors with a ready sentence and the host code', async () => {
    host(() => ({ sheets: [{ name: 'S', columns: ['Name', 'Sum'], rows: [['Dana', 3], ['Noam']], rtl: false }] }));
    expect(await readSheet(new File(['a'], 'x.csv'))).toEqual([{ name: 'S', columns: ['Name', 'Sum'], rtl: false, rows: [{ Name: 'Dana', Sum: 3 }, { Name: 'Noam', Sum: null }] }]);
    vi.stubGlobal('hyper', { invoke: async () => { throw Object.assign(new Error('x'), { code: 'documentTooLarge' }); } });
    await expect(readDocument(new Blob(['a']))).rejects.toMatchObject({ code: 'documentTooLarge', message: expect.stringContaining('too large') });
    vi.stubGlobal('hyper', undefined);
    await expect(readSheet(new Blob(['a']))).rejects.toMatchObject({ code: 'unavailable' });
  });

  it('refuses text where a file is expected, so an id is never read as the file', async () => {
    const calls = host(() => ({ sheets: [] }));
    await expect(readSheet('3f2b8c1e-0000-4000-8000-000000000000')).rejects.toMatchObject({ code: 'badRequest' });
    await expect(readDocument('report.docx')).rejects.toMatchObject({ code: 'badRequest' });
    await expect(makeDocument('a.docx', [{ image: 'logo.png' }])).rejects.toMatchObject({ code: 'badRequest' });
    expect(calls).toEqual([]);
  });

  it('draws pictures again at most 1600 px, as PNG or JPEG, and refuses what is not a picture or too many', async () => {
    const calls = host(() => ({ data: new Blob(['d']) }));
    const drawn = pictures({ width: 4000, height: 3000 });
    await makeDocument('a.docx', [{ image: new Blob(['w'], { type: 'image/webp' }) }, { image: new Blob(['p'], { type: 'image/png' }) }]);
    const blocks = (calls[0]!.args as { blocks: { image: Blob }[] }).blocks;
    expect(blocks.map(block => block.image.type)).toEqual(['image/jpeg', 'image/png']);
    expect(drawn).toEqual([[0, 0, 1600, 1200], [0, 0, 1600, 1200]]);
    await expect(makeDocument('a.docx', [{ image: new Blob(['x'], { type: 'text/plain' }) }])).rejects.toMatchObject({ code: 'unsupportedImage' });
    await expect(makeDocument('a.docx', Array.from({ length: 65 }, () => ({ image: new Blob(['p'], { type: 'image/png' }) })))).rejects.toMatchObject({ code: 'tooManyImages' });
    expect(calls).toHaveLength(1);
  });

  it('turns images into Blobs and keeps only known block fields', async () => {
    const calls = host(() => ({ data: new Blob(['d']) }));
    pictures({ width: 40, height: 20 });
    await makeDocument('letter.docx', ['plain', { heading: 'T', level: 2, extra: 1 }, { image: new Blob(['i'], { type: 'image/png' }), width: 50 }, { table: [['a', 1]], header: false }, { nope: 1 }], { rtl: true });
    const args = calls[0]!.args as { blocks: Record<string, unknown>[]; rtl: boolean };
    expect(args.rtl).toBe(true);
    expect(args.blocks.map(block => Object.keys(block).join(','))).toEqual(['text', 'heading,level', 'image,width', 'table,header']);
    expect(args.blocks[2]!.image).toBeInstanceOf(Blob);
    await expect(makeDocument('letter.pdf', [])).rejects.toMatchObject({ code: 'unsupportedType' });
  });

  it('shows document HTML through the same allowlist, with each block in the direction of its first letter', () => {
    expect(hyperDocumentHtml('<p onclick="x()">שלום <a href="https://x">קישור</a><script>x()</script></p><img src="https://x/a.png"><table><tr><td><p dir="ltr">שם</p></td></tr></table><form><input></form>'))
      .toBe('<p dir="rtl">שלום קישור</p><table dir="rtl"><tbody><tr><td dir="rtl"><p dir="rtl">שם</p></td></tr></tbody></table>');
  });

  it('lays a document out in the direction of its first letter, so a picture follows a Hebrew document', () => {
    const image = '<p><img src="data:image/png;base64,AAAA"></p>';
    expect(renderToStaticMarkup(createElement(DocumentView, { html: '<h1>דוח</h1>' + image }))).toMatch(/^<div dir="rtl" class="hy-document">/);
    expect(renderToStaticMarkup(createElement(DocumentView, { html: '<h1>Report</h1>' + image, dir: 'rtl' }))).toMatch(/^<div dir="rtl"/);
    expect(renderToStaticMarkup(createElement(DocumentView, { html: image }))).toMatch(/^<div class="hy-document">/);
  });
});

describe('PDF SDK', () => {
  afterEach(() => { document.documentElement.removeAttribute('data-theme'); document.body.innerHTML = ''; document.head.innerHTML = ''; });

  it('prints a copy of the element: pictures inlined, form values as text, hidden parts left out, light theme, ancestors kept', async () => {
    document.documentElement.setAttribute('data-theme', 'dark');
    document.documentElement.setAttribute('dir', 'rtl');
    document.head.innerHTML = '<style>.card{color:red}.private{visibility:hidden}</style>';
    // The frame cannot fetch (connect-src 'none'): a blob: picture comes from the app's own object URLs.
    const urls = new AbortController();
    installObjectUrlRegistry(urls.signal);
    const picture = URL.createObjectURL(new Blob(['i'], { type: 'image/png' }));
    document.body.innerHTML = '<div id="hyper-root"><main class="shell"><section class="card" id="report"><h1>דוח</h1><canvas></canvas>'
      + '<img src="' + picture + '" srcset="a.png 2x"><img src="https://remote.example/a.png"><input value="דנה"><input type="checkbox" checked>'
      + '<select><option>Basic</option><option selected>Pro</option></select><textarea>line</textarea><button data-print="hidden">Print</button>'
      + '<input hidden value="secret one"><textarea style="display:none">secret two</textarea>'
      + '<input class="private" value="secret three"><select style="opacity:0"><option>secret four</option></select></section></main></div>';
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,Q0FO');
    const fetched: string[] = [];
    vi.stubGlobal('fetch', async (url: URL) => { fetched.push(String(url)); throw new TypeError('Refused to connect'); });
    const calls = host(() => ({ data: new Blob(['%PDF']) }));
    await makePdf(document.getElementById('report'), { landscape: true });
    const args = calls[0]!.args as { html: Blob; pageSize: string; landscape: boolean };
    expect(args).toMatchObject({ pageSize: 'A4', landscape: true });
    const page = new DOMParser().parseFromString(await args.html.text(), 'text/html');
    expect(page.documentElement.getAttribute('data-theme')).toBe('light');
    expect(page.documentElement.getAttribute('dir')).toBe('rtl');
    expect(page.head.textContent).toContain('.card');
    expect(page.querySelector('main.shell > section#report')).not.toBeNull();
    expect(page.querySelector('#hyper-root')?.hasAttribute('data-hyper-print-open')).toBe(true);
    expect([...page.querySelectorAll('img')].map(img => img.getAttribute('src'))).toEqual(['data:image/png;base64,Q0FO', 'data:image/png;base64,aQ==', null]);
    expect(page.querySelector('[srcset]')).toBeNull();
    expect(fetched).toEqual([]);
    urls.abort();
    expect(page.querySelectorAll('input, select, textarea, button, canvas')).toHaveLength(0);
    expect([...page.querySelectorAll('[data-hyper-print-value]')].map(span => span.textContent)).toEqual(['דנה', '☑', 'Pro', 'line']);
    expect(page.body.innerHTML).not.toContain('secret');
  });

  it('prints a canvas or a field passed directly', async () => {
    document.body.innerHTML = '<div id="hyper-root"><canvas id="chart" class="big"></canvas><textarea id="note">שורה</textarea></div>';
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,Q0FO');
    const calls = host(() => ({ data: new Blob(['%PDF']) }));
    await makePdf(document.getElementById('chart'));
    await makePdf(document.getElementById('note'));
    const pages = await Promise.all(calls.map(async call => new DOMParser().parseFromString(await (call.args as { html: Blob }).html.text(), 'text/html')));
    expect(pages[0]!.querySelector('#hyper-root > img.big')?.getAttribute('src')).toBe('data:image/png;base64,Q0FO');
    expect(pages[0]!.querySelector('canvas')).toBeNull();
    expect(pages[1]!.querySelector('#hyper-root > [data-hyper-print-value]')?.textContent).toBe('שורה');
    expect(pages[1]!.querySelector('textarea')).toBeNull();
  });

  it('prints the whole app for null and refuses what is not an element or a page too large', async () => {
    document.body.innerHTML = '<div id="hyper-root"><p>All of it</p></div><div class="toast">Saved</div>';
    const calls = host(() => ({ data: new Blob(['%PDF']) }));
    await makePdf(null, { pageSize: 'Letter' });
    const html = await (calls[0]!.args as { html: Blob }).html.text();
    expect(html).toContain('All of it');
    expect(html).not.toContain('Saved');
    expect((calls[0]!.args as { pageSize: string }).pageSize).toBe('Letter');
    await expect(makePdf('report')).rejects.toMatchObject({ code: 'badRequest' });
    document.body.innerHTML = '<div id="hyper-root"><p>' + 'x'.repeat(21 * 1024 * 1024) + '</p></div>';
    await expect(makePdf(null)).rejects.toMatchObject({ code: 'documentTooLarge' });
    expect(calls).toHaveLength(1);
  });

  it('keeps an opened PDF by its id, renders its pages, and edits it without sending its bytes again', async () => {
    const id = '3f2b8c1e-0000-4000-8000-000000000000';
    const calls = host(({ method }) => method === 'documents.openPdf' ? { id, pages: [{ width: 595, height: 842, text: 'x' }], fields: [], truncated: false } : { data: new Blob(['r']) });
    pictures({ width: 3200, height: 800 });
    const opened = await openPdf(new File(['%PDF'], 'form.pdf'));
    expect(opened).not.toHaveProperty('id');
    expect(opened.pages).toHaveLength(1);
    await opened.render(0, 99);
    expect(calls[1]).toEqual({ method: 'documents.renderPage', args: { id, page: 0, scale: 8 } });
    const other = new Blob(['%PDF']);
    await editPdf([opened, other], {
      values: { 'Full name': 'דנה' }, pages: [{ source: 1, page: 0, rotate: 90, extra: 1 }, { source: 0, page: 0 }], flatten: true,
      overlays: [{ page: 0, x: 10, y: 20, text: 'שלום', align: 'start', extra: 1 }, { page: 0, x: 1, y: 2, image: new Blob(['p'], { type: 'image/png' }), width: 100 }],
    });
    const args = calls[2]!.args as { sources: unknown[]; overlays: Record<string, unknown>[]; pages: unknown[] };
    expect(calls[2]!.method).toBe('documents.editPdf');
    expect(args.sources).toEqual([{ id }, { data: other }]);
    expect(args.pages).toEqual([{ source: 1, page: 0, rotate: 90 }, { source: 0, page: 0 }]);
    expect(args.overlays[0]).toEqual({ page: 0, x: 10, y: 20, text: 'שלום', align: 'start' });
    expect(Object.keys(args.overlays[1]!)).toEqual(['page', 'x', 'y', 'width', 'image']);
    expect((args.overlays[1]!.image as Blob).type).toBe('image/png');
    expect(args).toMatchObject({ values: { 'Full name': 'דנה' }, flatten: true });
  });

  it('refuses ids, names and too many pictures before anything is sent', async () => {
    const calls = host(() => ({ data: new Blob(['r']) }));
    await expect(openPdf('form.pdf')).rejects.toMatchObject({ code: 'badRequest' });
    await expect(editPdf('3f2b8c1e-0000-4000-8000-000000000000')).rejects.toMatchObject({ code: 'badRequest' });
    await expect(editPdf({ id: '3f2b8c1e-0000-4000-8000-000000000000' })).rejects.toMatchObject({ code: 'unreadableDocument' });
    await expect(editPdf(new Blob(['%PDF']), { overlays: Array.from({ length: 64 }, () => ({ page: 0, x: 0, y: 0, image: new Blob(['p']) })) })).rejects.toMatchObject({ code: 'tooManyImages' });
    expect(calls).toEqual([]);
  });
});
