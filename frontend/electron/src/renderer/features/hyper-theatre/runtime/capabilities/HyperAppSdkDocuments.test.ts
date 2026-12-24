// @vitest-environment happy-dom
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DocumentView, hyperDocumentHtml, makeDocument, makeSheet, readDocument, readSheet } from './HyperAppSdkDocuments';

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
